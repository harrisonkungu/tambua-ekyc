/**
 * Plain-language reasons for a failed head-turn liveness check, built from the verifier's
 * per-check results. Pure and deterministic; it restates what the verifier measured and never
 * decides a result. The numbers it quotes (angles, durations, frame counts) carry no identity data.
 */
export interface LivenessCheck { name: string; passed: boolean; detail?: string }
export interface LivenessFailure {
  /** For reviewers and logs: what was measured. */
  reviewer: string;
  /** For the person taking the check: what to do differently. */
  user: string;
}

const num = (s: string | undefined, re: RegExp): number | null => {
  const m = s?.match(re);
  return m ? Number(m[1]) : null;
};

/** The first failing check that explains the failure, or null if none (or no checks recorded). */
export function describeLivenessFailure(checks: LivenessCheck[] | null | undefined): LivenessFailure | null {
  if (!checks?.length) return null;
  const by = Object.fromEntries(checks.map(c => [c.name, c]));
  const failed = (n: string) => by[n] && !by[n].passed;

  if (failed('virtual_camera_not_detected')) {
    return {
      reviewer: 'A virtual or software camera was reported by the device, so the video is not a direct camera feed.',
      user: 'Use your phone\'s own camera, not a virtual camera or screen-sharing tool.',
    };
  }
  if (failed('face_present_all_frames')) {
    return {
      reviewer: `The face was not visible in every captured frame (${by.face_present_all_frames.detail ?? 'some frames had no face'}).`,
      user: 'Keep your whole face inside the oval for the entire check, in good light.',
    };
  }

  if (failed('correct_direction') || failed('head_turn_detected')) {
    const dir = by.correct_direction?.detail?.match(/expected (left|right)/)?.[1] ?? null;
    const shift = num(by.correct_direction?.detail, /yaw shift: (-?[\d.]+)/);
    const delta = num(by.head_turn_detected?.detail, /yaw delta: ([\d.]+)/);
    const need = num(by.head_turn_detected?.detail, /need >= (\d+)/) ?? 12;
    const opposite = dir === 'left' ? 'right' : dir === 'right' ? 'left' : null;
    // "shift" is signed toward the requested direction: negative means the head went the other way.
    if (dir && shift !== null && shift <= -3) {
      return {
        reviewer: `Wrong direction: this step asked for a turn to the ${dir}, but the head moved ${Math.abs(shift).toFixed(1)}° to the ${opposite}.`,
        user: `The second turn goes the OTHER way from the first. This time turn your head to your ${dir.toUpperCase()}, slowly and clearly, then hold.`,
      };
    }
    const moved = delta ?? (shift !== null ? Math.abs(shift) : null);
    return {
      reviewer: `Head turn too small: ${moved !== null ? moved.toFixed(1) + '°' : 'under the minimum'} measured${dir ? ` toward the ${dir}` : ''}, ${need}° or more needed.`,
      user: `Turn your head further${dir ? ` to your ${dir.toUpperCase()}` : ''}, until you are looking over your shoulder a little, and hold it for a moment.`,
    };
  }

  if (failed('return_to_center')) {
    return {
      reviewer: `The head did not come back to centre after the turn (${by.return_to_center.detail ?? 'return too far off'}).`,
      user: 'After each turn, look straight at the camera again and hold still.',
    };
  }
  if (failed('temporal_plausibility')) {
    return {
      reviewer: `Timing was outside the expected range (${by.temporal_plausibility.detail ?? 'duration or frame order'}).`,
      user: 'Do the turns at a steady, unhurried pace.',
    };
  }
  if (failed('face_bbox_consistency')) {
    return {
      reviewer: `The face moved too much toward or away from the camera (${by.face_bbox_consistency.detail ?? 'size varied'}).`,
      user: 'Hold the phone steady at arm\'s length and only turn your head.',
    };
  }
  const first = checks.find(c => !c.passed);
  return first ? { reviewer: `${first.name} failed${first.detail ? ` (${first.detail})` : ''}.`, user: 'Please try the liveness check again.' } : null;
}
