import { describe, it, expect } from 'vitest';
import { describeLivenessFailure, type LivenessCheck } from '../livenessMessages.js';
import { evaluateGate4 } from '../gates/gate4-liveCapture.js';
import { buildDecisionExplanation } from '../decisionExplanation.js';

const ok = (name: string, detail = ''): LivenessCheck => ({ name, passed: true, detail });
const bad = (name: string, detail: string): LivenessCheck => ({ name, passed: false, detail });
/** The checks recorded for the real failed attempt: head moved 4.5 degrees the wrong way. */
const wrongWay: LivenessCheck[] = [
  bad('correct_direction', 'expected left, yaw shift: -4.5'),
  ok('face_bbox_consistency', 'bbox area CV: 0.180 (need < 0.35), 20 faces measured'),
  ok('face_present_all_frames', '20/20 frames have faces'),
  bad('head_turn_detected', 'yaw delta: 4.5 degrees (need >= 12)'),
  ok('return_to_center', 'return delta: 4.1 degrees (need <= 8)'),
  ok('temporal_plausibility', 'duration: 13.4s (need 8-90s), chronological: true'),
  ok('virtual_camera_not_detected', 'label: "camera 1, facing front", suspected: false'),
];

describe('describeLivenessFailure', () => {
  it('says the head went the wrong way, and which way was asked', () => {
    const f = describeLivenessFailure(wrongWay)!;
    expect(f.reviewer).toMatch(/Wrong direction/);
    expect(f.reviewer).toMatch(/asked for a turn to the left/);
    expect(f.reviewer).toMatch(/4\.5° to the right/);
    expect(f.user).toMatch(/OTHER way/);
    expect(f.user).toMatch(/LEFT/);
  });

  it('says the turn was too small when it went the right way but not far enough', () => {
    const f = describeLivenessFailure([
      bad('correct_direction', 'expected right, yaw shift: 6.0'),
      bad('head_turn_detected', 'yaw delta: 6.0 degrees (need >= 12)'),
    ])!;
    expect(f.reviewer).toMatch(/too small: 6\.0°/);
    expect(f.reviewer).toMatch(/12° or more/);
    expect(f.user).toMatch(/RIGHT/);
  });

  it('prioritises a virtual camera and a missing face over the turn', () => {
    expect(describeLivenessFailure([bad('virtual_camera_not_detected', 'label: "OBS", suspected: true'), ...wrongWay.slice(0, 2)])!.reviewer).toMatch(/virtual/);
    expect(describeLivenessFailure([bad('face_present_all_frames', '15/20 frames have faces'), bad('head_turn_detected', 'yaw delta: 1.0 degrees (need >= 12)')])!.reviewer).toMatch(/not visible in every/);
  });

  it('explains return, timing and framing failures, and returns null when nothing is recorded', () => {
    expect(describeLivenessFailure([bad('return_to_center', 'return delta: 20.0 degrees (need <= 8)')])!.user).toMatch(/straight/);
    expect(describeLivenessFailure([bad('temporal_plausibility', 'duration: 3s (need 8-90s)')])!.user).toMatch(/pace/);
    expect(describeLivenessFailure([bad('face_bbox_consistency', 'bbox area CV: 0.5')])!.user).toMatch(/steady/);
    expect(describeLivenessFailure(undefined)).toBeNull();
    expect(describeLivenessFailure([])).toBeNull();
    expect(describeLivenessFailure([ok('correct_direction')])).toBeNull();
  });
});

describe('gate 4 and the explanation use the measured reason', () => {
  const live: any = { face_embedding: [0.1], face_confidence: 0.99, liveness_passed: false, liveness_score: 0.55, liveness_checks: wrongWay };

  it('names the direction in both the reviewer detail and the message to the applicant', () => {
    const g = evaluateGate4(live);
    expect(g.passed).toBe(false);
    expect(g.rejection_reason).toBe('LIVENESS_FAILED');
    expect(g.rejection_detail).toMatch(/Wrong direction/);
    expect(g.user_message).toMatch(/OTHER way/);
  });

  it('keeps the generic message when no per-check detail exists (passive liveness)', () => {
    const g = evaluateGate4({ ...live, liveness_checks: undefined });
    expect(g.rejection_detail).toMatch(/anti-spoofing check failed/);
    expect(g.user_message).toMatch(/live photo/);
  });

  it('shows one liveness reason, in the liveness stage, with the measurement', () => {
    const e = buildDecisionExplanation({
      status: 'failed',
      state: { rejection_reason: 'LIVENESS_FAILED', rejection_detail: 'x', liveness: { passed: false, score: 0.55, checks: wrongWay } },
    });
    const liveness = e.reasons.filter(r => r.code === 'LIVENESS_FAILED');
    expect(liveness).toHaveLength(1);
    expect(liveness[0].stage).toBe('liveness');
    expect(liveness[0].message).toMatch(/Wrong direction/);
  });
});
