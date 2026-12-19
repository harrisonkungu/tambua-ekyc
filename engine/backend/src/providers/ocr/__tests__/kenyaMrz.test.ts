import { describe, it, expect } from 'vitest';
import { buildKenyanMrzReport, classifyKenyanDocument, evaluateKenyanMrz, readMrzFromText } from '@idswyft/shared';
import { evaluateGate1 } from '../../../verification/gates/gate1-frontDocument.js';
import { evaluateGate2 } from '../../../verification/gates/gate2-backDocument.js';

// ── ICAO 9303 TD3 builder: check digits computed here, independent of the code under test ──
const W = [7, 3, 1];
const val = (c: string) => (c === '<' ? 0 : /\d/.test(c) ? +c : c.charCodeAt(0) - 55);
const cd = (s: string) => String([...s].reduce((a, c, i) => a + val(c) * W[i % 3], 0) % 10);
const pad = (s: string, n: number) => (s + '<'.repeat(n)).slice(0, n);

interface P { code?: string; state?: string; nat?: string; num?: string; dob?: string; sex?: string; exp?: string; sur?: string; given?: string; badDob?: boolean }
function td3(p: P = {}): string[] {
  const { code = 'P<', state = 'KEN', nat = 'KEN', num = 'A1234567', dob = '960620', sex = 'M', exp = '350321', sur = 'DOE', given = 'JANE<WANJIRU' } = p;
  const l1 = pad(`${code}${state}${sur}<<${given}`, 44);
  const n = pad(num, 9);
  const dobCd = p.badDob ? String((+cd(dob) + 1) % 10) : cd(dob);
  const body = `${n}${cd(n)}${nat}${dob}${dobCd}${sex}${exp}${cd(exp)}${pad('', 14)}${cd(pad('', 14))}`;
  const composite = cd(body.slice(0, 10) + body.slice(13, 20) + body.slice(21, 43));
  return [l1, `${body}${composite}`];
}
const text = (lines: string[], extra = 'REPUBLIC OF KENYA\nPASSPORT\n') => `${extra}${lines.join('\n')}`;
const NOW = new Date('2026-12-16T00:00:00Z');
const printedOk = { name: 'JANE WANJIRU DOE', document_number: 'A1234567', date_of_birth: '1996-06-20', expiration_date: '2035-03-21' };

describe('Kenyan passport MRZ', () => {
  it('passes a valid, consistent passport', () => {
    const r = buildKenyanMrzReport(text(td3()), printedOk, 'KE', NOW)!;
    expect(r.verdict).toBe('PASS');
    expect(r.failed_codes).toEqual([]);
  });

  it('rejects a failed check digit', () => {
    const r = buildKenyanMrzReport(text(td3({ badDob: true })), {}, 'KE', NOW)!;
    expect(r.verdict).toBe('REJECT');
    expect(r.failed_codes).toContain('MRZ_CHECK_DIGITS');
  });

  it('rejects a non-KEN issuing state on a document presented as Kenyan', () => {
    const r = buildKenyanMrzReport(text(td3({ state: 'UGA' })), {}, 'KE', NOW)!;
    expect(r.failed_codes).toContain('MRZ_ISSUING_STATE');
    expect(r.verdict).toBe('REJECT');
  });

  it('sends a KEN passport with another nationality to review, not reject', () => {
    const r = buildKenyanMrzReport(text(td3({ nat: 'UGA' })), {}, 'KE', NOW)!;
    expect(r.failed_codes).toEqual(['MRZ_PASSPORT_NATIONALITY']);
    expect(r.verdict).toBe('REVIEW');
  });

  it('rejects an expired document', () => {
    const r = buildKenyanMrzReport(text(td3({ exp: '200101' })), {}, 'KE', NOW)!;
    expect(r.failed_codes).toContain('DOCUMENT_EXPIRED');
    expect(r.verdict).toBe('REJECT');
  });

  it('rejects when the printed date of birth contradicts the MRZ', () => {
    const r = buildKenyanMrzReport(text(td3()), { ...printedOk, date_of_birth: '1990-01-01' }, 'KE', NOW)!;
    expect(r.failed_codes).toContain('PRINTED_MRZ_DOB');
    expect(r.verdict).toBe('REJECT');
  });

  it('treats a one-character OCR slip in the printed number as review, a different number as reject', () => {
    const slip = buildKenyanMrzReport(text(td3()), { ...printedOk, document_number: 'A1234561' }, 'KE', NOW)!;
    expect(slip.verdict).toBe('REVIEW');
    const other = buildKenyanMrzReport(text(td3()), { ...printedOk, document_number: 'B9999999' }, 'KE', NOW)!;
    expect(other.verdict).toBe('REJECT');
  });

  it('compares names regardless of order and accents', () => {
    const r = buildKenyanMrzReport(text(td3()), { ...printedOk, name: 'Doe, Jane Wanjiru' }, 'KE', NOW)!;
    expect(r.failed_codes).not.toContain('PRINTED_MRZ_NAME');
    const bad = buildKenyanMrzReport(text(td3()), { ...printedOk, name: 'PETER OTIENO ODHIAMBO' }, 'KE', NOW)!;
    expect(bad.failed_codes).toContain('PRINTED_MRZ_NAME');
  });

  it('skips comparisons for printed fields that were not read', () => {
    const r = buildKenyanMrzReport(text(td3()), {}, 'KE', NOW)!;
    expect(r.checks.some(c => c.code.startsWith('PRINTED_'))).toBe(false);
  });

  it('never puts field values in the report', () => {
    const r = buildKenyanMrzReport(text(td3({ badDob: true })), printedOk, 'KE', NOW)!;
    const blob = JSON.stringify(r);
    for (const v of ['DOE', 'WANJIRU', 'A1234567', '960620', '1996-06-20']) expect(blob).not.toContain(v);
  });

  it('returns null for non-Kenyan text and for Kenyan text without an MRZ', () => {
    expect(buildKenyanMrzReport(text(td3({ state: 'GBR', nat: 'GBR' }), 'UNITED KINGDOM\nPASSPORT\n'), {}, undefined, NOW)).toBeNull();
    expect(buildKenyanMrzReport('REPUBLIC OF KENYA\nNATIONAL IDENTITY CARD\nID NUMBER 12345678', {}, 'KE', NOW)).toBeNull();
  });

  it('the builder really is ICAO-valid (guards the test helper)', () => {
    expect(readMrzFromText(text(td3()))!.valid).toBe(true);
  });
});

describe('classifyKenyanDocument', () => {
  it.each([
    ['REPUBLIC OF KENYA\nPASSPORT\nP<KENDOE<<JANE<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'passport'],
    ['JAMHURIYA KENYA KITAMBULISHO CHA TAIFA\nREPUBLIC OF KENYA NATIONAL IDENTITY CARD\nID NUMBER 12345678 Maisha', 'maisha_card'],
    ['REPUBLIC OF KENYA\nNATIONAL IDENTITY CARD\nFULL NAMES JANE DOE\nDISTRICT OF BIRTH NAIROBI\nSERIAL NUMBER 123456789', 'legacy_id'],
    ['REPUBLIC OF KENYA\nDRIVING LICENCE', 'driving_licence'],
    ['REPUBLIC OF KENYA\nREFUGEE IDENTITY CARD', 'refugee_id'],
    ['REPUBLIC OF KENYA\nALIEN CARD', 'alien_id'],
    ['REPUBLIC OF KENYA\nKENYA DEFENCE FORCES', 'military_id'],
  ])('%j -> %s', (t, v) => expect(classifyKenyanDocument(t as string)).toBe(v));

  it('returns null for non-Kenyan and empty text', () => {
    expect(classifyKenyanDocument('UNITED STATES DRIVER LICENSE')).toBeNull();
    expect(classifyKenyanDocument(undefined)).toBeNull();
  });
});

describe('gates', () => {
  const base: any = { ocr: { full_name: 'A B', date_of_birth: '1990-01-01', id_number: '1' }, face_embedding: null, face_confidence: 0.9, ocr_confidence: 0.95, mrz_from_front: null, authenticity: undefined };

  it('gate 1 hard-rejects a REJECT MRZ verdict', () => {
    const rep = buildKenyanMrzReport(text(td3({ badDob: true })), {}, 'KE', NOW)!;
    const g = evaluateGate1({ ...base, mrz_checks: rep });
    expect(g.passed).toBe(false);
    expect(g.rejection_reason).toBe('MRZ_VALIDATION_FAILED');
  });

  it('gate 1 passes PASS and REVIEW verdicts', () => {
    const pass = buildKenyanMrzReport(text(td3()), printedOk, 'KE', NOW)!;
    expect(evaluateGate1({ ...base, mrz_checks: pass }).passed).toBe(true);
    const review = buildKenyanMrzReport(text(td3({ nat: 'UGA' })), {}, 'KE', NOW)!;
    expect(evaluateGate1({ ...base, mrz_checks: review }).passed).toBe(true);
  });

  it('gate 2 rejects a back MRZ from another state for a Kenyan document, and accepts KEN', () => {
    const back = (iss: string): any => ({ qr_payload: null, barcode_format: 'MRZ_TD1', raw_barcode_data: null, mrz_result: { raw_lines: ['X'.repeat(30)], checksums_valid: true, fields: { issuing_country: iss } } });
    const front: any = { mrz_from_front: null };
    expect(evaluateGate2(back('UGA'), front, 'KE').rejection_reason).toBe('BACK_MRZ_ISSUER_MISMATCH');
    expect(evaluateGate2(back('KEN'), front, 'KE').passed).toBe(true);
    expect(evaluateGate2(back('UGA'), front, 'UG').passed).toBe(true);
  });
});
