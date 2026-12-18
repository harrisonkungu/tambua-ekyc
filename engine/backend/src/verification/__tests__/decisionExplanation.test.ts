import { describe, it, expect } from 'vitest';
import { buildDecisionExplanation } from '../decisionExplanation.js';

const fs = (score: number, passed: boolean, weight: number) => ({ score, passed, weight });
/** The stored state of the real manual-review run: values invented, shape as stored. */
const reviewState = () => ({
  front_extraction: {
    face_confidence: 0,
    ocr: { full_name: 'JANE WANJIRU DOE', id_number: '12345678', date_of_birth: '1996-06-20', expiry_date: '2035-03-21', nationality: 'F KEN 20.06.1996' },
  },
  back_extraction: { qr_payload: { id_number: '', date_of_birth: '1996-06-20', expiry_date: '2035-03-21', nationality: 'KEN', full_name: '', mrz_unverified_fields: '' } },
  cross_validation: {
    verdict: 'REVIEW', overall_score: 0.92, has_critical_failure: false, document_expired: false,
    field_scores: {
      full_name: fs(1, true, 0.25), id_number: fs(0, false, 0.4), expiry_date: fs(1, true, 0.1),
      nationality: fs(0, false, 0.05), date_of_birth: fs(1, true, 0.2),
    },
  },
  liveness: { passed: true, score: 1 },
  face_match: { similarity_score: 0, passed: false, threshold_used: 0.6 },
});

describe('buildDecisionExplanation', () => {
  it('explains a manual review: unreadable back number, portrait not found, face match', () => {
    const e = buildDecisionExplanation({ status: 'manual_review', state: reviewState() });
    const codes = e.reasons.map(r => r.code);
    expect(codes).toContain('FRONT_PORTRAIT_NOT_FOUND');
    expect(codes).toContain('BACK_FIELD_UNREADABLE');
    expect(codes).toContain('FACE_MATCH_FAILED');
    expect(e.reasons.every(r => r.severity !== 'blocking')).toBe(true);
    expect(e.headline).toMatch(/manual review/i);
    expect(e.reasons.find(r => r.code === 'FACE_MATCH_FAILED')!.message).toMatch(/no document portrait/);
  });

  it('builds a front/back comparison table with the outcome of each field', () => {
    const t = buildDecisionExplanation({ status: 'manual_review', state: reviewState() }).field_comparison;
    const by = Object.fromEntries(t.map(r => [r.field, r]));
    expect(by.id_number).toMatchObject({ front: '12345678', back: null, outcome: 'unreadable_on_back' });
    expect(by.date_of_birth.outcome).toBe('match');
    expect(by.full_name.outcome).toBe('match');
  });

  it('separates a mismatch from an unreadable field', () => {
    const s: any = reviewState();
    s.back_extraction.qr_payload.id_number = '87654321';
    s.cross_validation.has_critical_failure = true;
    const e = buildDecisionExplanation({ status: 'failed', state: { ...s, rejection_reason: 'CROSS_VALIDATION_FAILED', rejection_detail: 'Critical field mismatch detected (score: 0.07)' } });
    expect(e.field_comparison.find(r => r.field === 'id_number')!.outcome).toBe('mismatch');
    expect(e.reasons.find(r => r.code === 'FIELD_MISMATCH')!.severity).toBe('blocking');
    expect(e.headline).toMatch(/^Rejected: /);
  });

  it('reports failed check digits and does not call them tampering', () => {
    const s: any = reviewState();
    s.back_extraction.qr_payload.mrz_unverified_fields = 'date_of_birth';
    const r = buildDecisionExplanation({ status: 'manual_review', state: s }).reasons.find(x => x.code === 'BACK_CHECK_DIGIT_FAILED')!;
    expect(r.message).toMatch(/date_of_birth/);
    expect(r.message).toMatch(/camera misread/);
  });

  it('a clean verification has no reasons', () => {
    const s: any = reviewState();
    s.front_extraction.face_confidence = 0.9;
    s.back_extraction.qr_payload.id_number = '12345678';
    s.cross_validation = { verdict: 'PASS', overall_score: 1, has_critical_failure: false, document_expired: false,
      field_scores: { id_number: fs(1, true, 0.4) } };
    s.face_match = { similarity_score: 0.9, passed: true, threshold_used: 0.6 };
    const e = buildDecisionExplanation({ status: 'verified', state: s });
    expect(e.reasons).toEqual([]);
    expect(e.headline).toMatch(/Verified/);
  });

  it('flags a failed liveness as blocking and handles an empty state', () => {
    const e = buildDecisionExplanation({ status: 'failed', state: { liveness: { passed: false, score: 0.4 } } });
    expect(e.reasons[0]).toMatchObject({ code: 'LIVENESS_FAILED', severity: 'blocking' });
    expect(() => buildDecisionExplanation({ status: 'pending', state: {} })).not.toThrow();
  });
});

describe('buildDecisionExplanation — fraud controls', () => {
  it('lists review and refuse findings with the numbers, and skips passes', () => {
    const state: any = { ...reviewState(), fraud_findings: [
      { control: 'photocopy_or_screen', risk: 0.9, detail: 'almost no colour', action: 'reject', review_at: 0.45, reject_at: 0.8 },
      { control: 'image_substitution', risk: 0.5, detail: 'portrait detail differs', action: 'review', review_at: 0.45, reject_at: null },
      { control: 'document_tampering', risk: 0.33, detail: 'authenticity 0.67', action: 'pass', review_at: 0.45, reject_at: 0.75 },
    ] };
    const e = buildDecisionExplanation({ status: 'failed', state });
    const hit = e.reasons.filter(r => r.code.startsWith('FRAUD_'));
    expect(hit.map(r => r.code).sort()).toEqual(['FRAUD_IMAGE_SUBSTITUTION', 'FRAUD_PHOTOCOPY_OR_SCREEN']);
    expect(hit.find(r => r.code === 'FRAUD_PHOTOCOPY_OR_SCREEN')!.severity).toBe('blocking');
    expect(hit.find(r => r.code === 'FRAUD_IMAGE_SUBSTITUTION')!.message).toContain('0.50');
  });
});
