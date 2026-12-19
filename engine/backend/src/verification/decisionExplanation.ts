/**
 * Plain-language explanation of a verification's outcome, for the developer dashboard.
 *
 * Pure and deterministic: it only restates what the gates already recorded in the session
 * state. It never decides anything and never changes a result; if a rule below disagrees
 * with a gate, the gate is right and this file is wrong.
 */
import { describeLivenessFailure } from './livenessMessages.js';

type Json = Record<string, any>;

export type ReasonSeverity = 'blocking' | 'review' | 'info';
export interface DecisionReason {
  code: string;
  severity: ReasonSeverity;
  stage: 'front' | 'back' | 'cross_validation' | 'liveness' | 'face_match' | 'risk';
  message: string;
}
export interface FieldComparison {
  field: string;
  label: string;
  front: string | null;
  back: string | null;
  score: number | null;
  weight: number | null;
  outcome: 'match' | 'mismatch' | 'unreadable_on_back' | 'unreadable_on_front' | 'not_compared' | 'not_on_card';
}
export interface DecisionExplanation {
  outcome: string;
  headline: string;
  reasons: DecisionReason[];
  field_comparison: FieldComparison[];
}

const LABELS: Record<string, string> = {
  full_name: 'Full name', id_number: 'ID number', date_of_birth: 'Date of birth',
  expiry_date: 'Expiry date', nationality: 'Nationality',
};
const FRONT_KEYS: Record<string, string[]> = {
  full_name: ['full_name', 'name'], id_number: ['id_number', 'document_number'],
  date_of_birth: ['date_of_birth'], expiry_date: ['expiry_date', 'expiration_date'], nationality: ['nationality'],
};
const BACK_KEYS: Record<string, string[]> = {
  full_name: ['full_name'], id_number: ['id_number'], date_of_birth: ['date_of_birth'],
  expiry_date: ['expiry_date'], nationality: ['nationality'],
};
const pick = (obj: Json | null | undefined, keys: string[]): string | null => {
  for (const k of keys) {
    const v = obj?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
};
const pct = (n: number) => `${(n * 100).toFixed(0)}%`;

export function buildDecisionExplanation(input: {
  status: string;
  state: Json;
  manualReviewReason?: string | null;
}): DecisionExplanation {
  const { state } = input;
  const reasons: DecisionReason[] = [];
  const add = (r: DecisionReason) => reasons.push(r);

  const front = state.front_extraction as Json | null;
  const back = state.back_extraction as Json | null;
  const xv = state.cross_validation as Json | null;
  const payload = back?.qr_payload as Json | undefined;

  // ── Gate that stopped the verification (liveness is explained in its own section below)
  const gateStage: Record<string, DecisionReason['stage']> = {
    LIVENESS_FAILED: 'liveness', FACE_NOT_DETECTED: 'liveness', FACE_MATCH_FAILED: 'face_match',
  };
  if (state.rejection_reason && state.rejection_reason !== 'LIVENESS_FAILED') {
    add({
      code: String(state.rejection_reason), severity: 'blocking',
      stage: gateStage[String(state.rejection_reason)] ?? (xv ? 'cross_validation' : back ? 'back' : 'front'),
      message: String(state.rejection_detail || state.rejection_reason),
    });
  }

  // ── Front document
  if (front) {
    if (!(front.face_confidence > 0)) {
      add({ code: 'FRONT_PORTRAIT_NOT_FOUND', severity: 'review', stage: 'front',
        message: 'No portrait was detected on the front of the ID, so the live selfie could not be compared with the document photo. Retake the front with the photo area sharp, evenly lit and without glare.' });
    }
    const mrz = front.mrz_checks;
    if (mrz?.verdict && mrz.verdict !== 'PASS') {
      add({ code: 'FRONT_MRZ_' + mrz.verdict, severity: mrz.verdict === 'REJECT' ? 'blocking' : 'review', stage: 'front',
        message: `Machine-readable zone on the front: ${String(mrz.verdict).toLowerCase()}${(mrz.failed_codes?.length ? ' (' + mrz.failed_codes.join(', ') + ')' : '')}.` });
    }
    const flags: string[] = front.authenticity?.flags ?? front.authenticity?.reasons ?? [];
    if (flags.length) {
      add({ code: 'FRONT_AUTHENTICITY_NOTES', severity: 'info', stage: 'front',
        message: `Authenticity signals noted (not on their own a reason for review): ${flags.join(', ')}.` });
    }
  }

  // ── Back document and the front/back comparison
  const comparison: FieldComparison[] = [];
  const gen2 = payload?.document_variant === 'KE_GEN2' || front?.ocr?.document_variant === 'KE_GEN2';
  if (xv?.field_scores) {
    for (const [field, fs] of Object.entries<Json>(xv.field_scores)) {
      const f = pick(front?.ocr, FRONT_KEYS[field] ?? [field]);
      let b = pick(payload, BACK_KEYS[field] ?? [field]);
      // A Kenyan back carries the name only as the third zone line; show it (chevrons as spaces).
      if (!b && field === 'full_name') {
        const line = pick(payload, ['mrz_name_line']);
        if (line) b = line.replace(/<+/g, ' ').trim();
      }
      let outcome: FieldComparison['outcome'];
      // The older Kenyan card prints no expiry date and no nationality: that is not a read failure.
      if (gen2 && (field === 'expiry_date' || field === 'nationality') && !f && !b) outcome = 'not_on_card';
      else if (fs.passed) outcome = 'match';
      else if (!f) outcome = 'unreadable_on_front';
      else if (!b) outcome = 'unreadable_on_back';
      else outcome = 'mismatch';
      comparison.push({
        field, label: LABELS[field] ?? field, front: f, back: b,
        score: typeof fs.score === 'number' ? fs.score : null,
        weight: typeof fs.weight === 'number' ? fs.weight : null, outcome,
      });
    }
    if (gen2) {
      // Extra identifiers only this card has, both check-digit verified on the back.
      for (const [field, label, fk, bk] of [
        ['serial_number', 'Serial number', 'serial_number', 'serial_number'],
        ['date_of_issue', 'Date of issue', 'date_of_issue', 'date_of_issue'],
      ] as const) {
        const f = pick(front?.ocr, [fk]); const b = pick(payload, [bk]);
        if (!f && !b) continue;
        const outcome: FieldComparison['outcome'] = !f ? 'unreadable_on_front' : !b ? 'unreadable_on_back' : f === b ? 'match' : 'mismatch';
        comparison.push({ field, label, front: f, back: b, score: null, weight: null, outcome });
        if (outcome === 'mismatch') {
          add({ code: 'FIELD_MISMATCH', severity: 'review', stage: 'cross_validation',
            message: `${label} differs between front and back (${f} vs ${b}). The back's value passed its check digit, so the front was probably misread, but a person should confirm.` });
        }
      }
    }
    const unverified = String(payload?.mrz_unverified_fields || '').split(',').filter(Boolean);
    if (unverified.length) {
      add({ code: 'BACK_CHECK_DIGIT_FAILED', severity: 'review', stage: 'back',
        message: `The back's machine-readable zone failed its check digit for: ${unverified.join(', ')}. Those values were ignored rather than trusted (a camera misread and tampering look the same to a check digit).` });
    }
    for (const c of comparison) {
      if (c.outcome === 'unreadable_on_back') {
        add({ code: 'BACK_FIELD_UNREADABLE', severity: 'review', stage: 'back',
          message: `${c.label} could not be read from the back, so it could not be compared with the front (${pct(c.weight ?? 0)} of the match). The card was not rejected; it needs a person to look. A sharper, closer photo of the bottom strip of the back usually fixes this.` });
      } else if (c.outcome === 'unreadable_on_front') {
        add({ code: 'FRONT_FIELD_UNREADABLE', severity: 'review', stage: 'front',
          message: `${c.label} could not be read from the front, so it could not be compared with the back.` });
      } else if (c.outcome === 'mismatch') {
        add({ code: 'FIELD_MISMATCH', severity: (xv.has_critical_failure ? 'blocking' : 'review'), stage: 'cross_validation',
          message: `${c.label} differs between front and back (similarity ${pct(c.score ?? 0)}).` });
      }
    }
    if (xv.document_expired) {
      add({ code: 'DOCUMENT_EXPIRED', severity: 'blocking', stage: 'cross_validation', message: 'The document is past its expiry date.' });
    }
    if (xv.verdict === 'REVIEW' && !reasons.some(r => r.stage === 'back' || r.code === 'FIELD_MISMATCH' || r.code === 'FRONT_FIELD_UNREADABLE')) {
      add({ code: 'CROSS_VALIDATION_REVIEW', severity: 'review', stage: 'cross_validation',
        message: `Front and back could not be fully confirmed (match ${pct(xv.overall_score ?? 0)}).` });
    }
  } else if (front && back && !xv) {
    add({ code: 'BACK_NOT_COMPARED', severity: 'info', stage: 'back', message: 'The back was uploaded but not compared with the front.' });
  }

  // ── Liveness
  const lv = state.liveness as Json | null;
  if (lv) {
    if (!lv.passed) {
      const why = describeLivenessFailure(lv.checks);
      add({ code: 'LIVENESS_FAILED', severity: 'blocking', stage: 'liveness',
        message: `Liveness check failed (score ${pct(lv.score ?? 0)}). ${why ? why.reviewer : 'No per-check detail was recorded for this attempt (it ran before details were kept).'}` });
    }
  }

  // ── Face match
  const fm = state.face_match as Json | null;
  if (fm) {
    if (fm.skipped_reason) {
      add({ code: 'FACE_MATCH_SKIPPED', severity: 'review', stage: 'face_match', message: `Automatic face match did not decide this case${typeof fm.similarity_score === 'number' ? ` (score ${pct(fm.similarity_score)}; a score on an ID-card photo cannot tell two people apart)` : ''}: ${fm.skipped_reason}.` });
    } else if (!fm.passed) {
      const noDocFace = front && !(front.face_confidence > 0);
      add({ code: 'FACE_MATCH_FAILED', severity: 'review', stage: 'face_match',
        message: noDocFace
          ? `Face match scored ${pct(fm.similarity_score ?? 0)} because there was no document portrait to compare against (see the front-document note).`
          : `The selfie is not similar enough to the document photo (${pct(fm.similarity_score ?? 0)}, needs ${pct(fm.threshold_used ?? 0)}).` });
    }
  }

  // ── Fraud controls (portal policy): every finding that asked for review or refused the case
  for (const f of (state as any).fraud_findings ?? []) {
    if (f.action === 'pass') continue;
    add({
      code: 'FRAUD_' + String(f.control).toUpperCase(), severity: f.action === 'reject' ? 'blocking' : 'review',
      stage: f.control === 'deepfake' ? 'liveness' : 'front',
      message: `${String(f.control).replace(/_/g, ' ')}: risk ${Number(f.risk).toFixed(2)} (${f.action === 'reject' ? 'refuse' : 'review'} at ${(f.action === 'reject' ? f.reject_at : f.review_at)?.toFixed?.(2)}). ${f.detail}.`,
    });
  }
  // ── Risk flags that route to review
  if ((state.velocity_analysis?.flags?.length ?? 0) > 0) {
    add({ code: 'VELOCITY_FLAGS', severity: 'review', stage: 'risk', message: `Velocity flags: ${state.velocity_analysis.flags.join(', ')}.` });
  }

  if (input.manualReviewReason && !reasons.some(r => r.severity !== 'info')) {
    add({ code: 'MANUAL_REVIEW', severity: 'review', stage: 'risk', message: input.manualReviewReason });
  }

  const blocking = reasons.filter(r => r.severity === 'blocking').length;
  const review = reasons.filter(r => r.severity === 'review').length;
  const headline =
    input.status === 'verified' ? 'Verified: every check passed.'
    : input.status === 'failed' ? `Rejected${blocking ? `: ${reasons.find(r => r.severity === 'blocking')!.message}` : '.'}`
    : input.status === 'manual_review' ? `Sent to manual review for ${review || 1} reason${review === 1 ? '' : 's'}; nothing was rejected outright.`
    : 'In progress.';

  return { outcome: input.status, headline, reasons, field_comparison: comparison };
}
