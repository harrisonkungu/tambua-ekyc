import { describe, it, expect } from 'vitest';
import { FLOW_PRESETS, applySingleSidedOverride, classifyDocument } from '@idswyft/shared';

describe('applySingleSidedOverride', () => {
  const full = FLOW_PRESETS.full;

  it('follows the chosen journey for a Kenyan national ID: the back step is kept', () => {
    expect(applySingleSidedOverride(full, 'national_id', 'KE')).toBe(full);
    expect(applySingleSidedOverride(full, 'national_id', 'ke')).toBe(full);
    expect(applySingleSidedOverride(FLOW_PRESETS.document_only, 'national_id', 'KE').requiresBack).toBe(true);
  });

  it('keeps the back step for other countries and for a missing country', () => {
    expect(applySingleSidedOverride(full, 'national_id', 'DE')).toBe(full);
    expect(applySingleSidedOverride(full, 'national_id', undefined)).toBe(full);
    expect(applySingleSidedOverride(full, 'national_id', null)).toBe(full);
  });

  it('keeps the back step for a Kenyan driving licence', () => {
    expect(applySingleSidedOverride(full, 'drivers_license', 'KE')).toBe(full);
  });

  it('still skips the back for passports, which have no back page', () => {
    expect(applySingleSidedOverride(full, 'passport', undefined).requiresBack).toBe(false);
    expect(applySingleSidedOverride(full, 'passport', 'KE').requiresBack).toBe(false);
  });

  it('leaves flows that already skip the back untouched', () => {
    const identity = FLOW_PRESETS.identity;
    expect(applySingleSidedOverride(identity, 'national_id', 'KE')).toBe(identity);
  });

  it('each journey keeps its own shape', () => {
    expect(FLOW_PRESETS.full).toMatchObject({ requiresBack: true, requiresLiveness: true, requiresFaceMatch: true });
    expect(FLOW_PRESETS.document_only).toMatchObject({ requiresBack: true, requiresLiveness: false, afterCrossVal: 'COMPLETE' });
    expect(FLOW_PRESETS.identity).toMatchObject({ requiresBack: false, requiresLiveness: true, requiresFaceMatch: true });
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
