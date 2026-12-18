import { describe, it, expect } from 'vitest';
import {
  FRAUD_PRESETS, DEFAULT_FRAUD_POLICY, FRAUD_CONTROL_IDS, normalizeFraudPolicy, evaluateFraudSignals,
  worstAction, evaluateFaceMatchPolicy, frontIdSignals, liveCaptureSignals, rejectionFor,
} from '@idswyft/shared';

describe('fraud policy', () => {
  it('every preset covers every control and orders review before reject', () => {
    for (const p of Object.values(FRAUD_PRESETS)) {
      for (const id of FRAUD_CONTROL_IDS) {
        const c = p.controls[id];
        expect(c).toBeDefined();
        if (c.review_at !== null && c.reject_at !== null) expect(c.reject_at).toBeGreaterThanOrEqual(c.review_at);
      }
    }
  });

  it('strict refuses earlier than recommended, lenient later', () => {
    const risk = 0.7;
    const act = (name: 'lenient' | 'recommended' | 'strict') =>
      evaluateFraudSignals([{ control: 'photocopy_or_screen', risk, detail: '' }], FRAUD_PRESETS[name])[0].action;
    expect(act('strict')).toBe('reject');
    expect(act('recommended')).toBe('review');
    expect(act('lenient')).toBe('review');
    expect(evaluateFraudSignals([{ control: 'photocopy_or_screen', risk: 0.2, detail: '' }], FRAUD_PRESETS.lenient)[0].action).toBe('pass');
  });

  it('a disabled control produces no finding; null cut-offs never act', () => {
    const p = normalizeFraudPolicy({ controls: { deepfake: { enabled: false } } });
    expect(evaluateFraudSignals([{ control: 'deepfake', risk: 1, detail: '' }], p)).toEqual([]);
    const f = evaluateFraudSignals([{ control: 'ai_generated_document', risk: 1, detail: '' }], DEFAULT_FRAUD_POLICY)[0];
    expect(f.action).toBe('review');
  });

  it('normalizes bad input: clamps, drops unknowns, keeps reject >= review', () => {
    const p = normalizeFraudPolicy({ controls: { document_tampering: { review_at: 0.8, reject_at: 0.2 }, nonsense: { enabled: true } } });
    expect(p.controls.document_tampering.reject_at).toBe(0.8);
    expect((p.controls as any).nonsense).toBeUndefined();
    expect(normalizeFraudPolicy({ controls: { deepfake: { review_at: 5 } } }).controls.deepfake.review_at).toBe(1);
    expect(normalizeFraudPolicy(null).preset).toBe('recommended');
    expect(normalizeFraudPolicy('junk')).toEqual(DEFAULT_FRAUD_POLICY);
  });

  it('a preset label that no longer matches the numbers becomes custom', () => {
    const p = normalizeFraudPolicy({ ...FRAUD_PRESETS.strict, controls: { ...FRAUD_PRESETS.strict.controls, deepfake: { enabled: true, review_at: 0.5, reject_at: 0.9 } } });
    expect(p.preset).toBe('custom');
    expect(normalizeFraudPolicy(FRAUD_PRESETS.strict).preset).toBe('strict');
  });

  it('worstAction ranks reject over review over pass', () => {
    const f = (action: any) => ({ control: 'deepfake' as const, risk: 0, detail: '', action, review_at: null, reject_at: null });
    expect(worstAction([f('pass'), f('review')])).toBe('review');
    expect(worstAction([f('review'), f('reject')])).toBe('reject');
    expect(worstAction([])).toBe('pass');
  });

  it('face match: refuses low, reviews by default, approves only when switched on', () => {
    expect(evaluateFaceMatchPolicy(0.4, DEFAULT_FRAUD_POLICY.face_match)).toBe('reject');
    expect(evaluateFaceMatchPolicy(0.9, DEFAULT_FRAUD_POLICY.face_match)).toBe('review');
    expect(evaluateFaceMatchPolicy(0.9, { reject_below: 0.6, auto_approve_at: 0.8 })).toBe('approve');
  });

  it('turns extraction signals into risks and skips missing detectors', () => {
    const sig = frontIdSignals({ authenticity: { score: 0.6, ganScore: 0.9, flags: ['MISSING_EXIF_JPEG'] } });
    expect(sig.map(s => s.control)).toEqual(['document_tampering', 'ai_generated_document']);
    expect(sig[0].risk).toBeCloseTo(0.4);
    expect(frontIdSignals({})).toEqual([]);
    expect(frontIdSignals({ authenticity: { score: 1, recapture: { risk: 0.7, reasons: ['moire'] } } }).some(s => s.control === 'photocopy_or_screen')).toBe(true);
  });

  it('ignores a deepfake reading of exactly 50/50 (model not installed)', () => {
    expect(liveCaptureSignals({ deepfake_check: { realProbability: 0.5, fakeProbability: 0.5 } })).toEqual([]);
    expect(liveCaptureSignals({ deepfake_check: { realProbability: 0.1, fakeProbability: 0.9 } })[0].risk).toBe(0.9);
  });

  it('rejection carries a reason code, message and the numbers behind it', () => {
    const f = evaluateFraudSignals([{ control: 'image_substitution', risk: 0.9, detail: 'portrait differs' }], DEFAULT_FRAUD_POLICY)[0];
    const r = rejectionFor(f);
    expect(r.reason).toBe('PORTRAIT_SUBSTITUTED');
    expect(r.detail).toContain('0.90');
  });
});
