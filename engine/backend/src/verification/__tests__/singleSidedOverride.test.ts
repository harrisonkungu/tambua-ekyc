import { describe, it, expect } from 'vitest';
import { FLOW_PRESETS, applySingleSidedOverride, classifyDocument } from '@idswyft/shared';

describe('applySingleSidedOverride', () => {
  const full = FLOW_PRESETS.full;

  it('skips the back step for a Kenyan national ID', () => {
    const flow = applySingleSidedOverride(full, 'national_id', 'KE');
    expect(flow.requiresBack).toBe(false);
    expect(flow.afterFront).toBe(full.afterCrossVal);
    expect(flow.requiresLiveness).toBe(true);
  });

  it('is case-insensitive on the country code', () => {
    expect(applySingleSidedOverride(full, 'national_id', 'ke').requiresBack).toBe(false);
  });

  it('keeps the back step for other countries and for a missing country', () => {
    expect(applySingleSidedOverride(full, 'national_id', 'DE')).toBe(full);
    expect(applySingleSidedOverride(full, 'national_id', undefined)).toBe(full);
    expect(applySingleSidedOverride(full, 'national_id', null)).toBe(full);
  });

  it('keeps the back step for a Kenyan driving licence', () => {
    expect(applySingleSidedOverride(full, 'drivers_license', 'KE')).toBe(full);
  });

  it('still skips the back for passports regardless of country', () => {
    expect(applySingleSidedOverride(full, 'passport', undefined).requiresBack).toBe(false);
  });

  it('leaves flows that already skip the back untouched', () => {
    const identity = FLOW_PRESETS.identity;
    expect(applySingleSidedOverride(identity, 'national_id', 'KE')).toBe(identity);
  });

  it('document_only completes after the front for a Kenyan ID', () => {
    const flow = applySingleSidedOverride(FLOW_PRESETS.document_only, 'national_id', 'KE');
    expect(flow.afterFront).toBe('COMPLETE');
  });
});

describe('classifyDocument — Kenya', () => {
  it('detects a Kenyan national ID from header plus field labels', () => {
    const r = classifyDocument('REPUBLIC OF KENYA\nSERIAL NUMBER 123456789\nID NUMBER 12345678\nFULL NAMES JANE DOE');
    expect(r.type).toBe('national_id');
    expect(r.signals).toContain('keyword_kenya_national_id');
  });

  it('does not classify a Kenyan passport as an ID', () => {
    expect(classifyDocument('REPUBLIC OF KENYA\nPASSPORT').type).toBe('passport');
  });

  it('does not treat the header alone as an ID', () => {
    expect(classifyDocument('REPUBLIC OF KENYA').signals).toContain('default_fallback');
  });
});
