import { describe, it, expect } from 'vitest';
import {
  readKenyaLegacyMrz, buildKenyaLegacyBackResult, refineKenyanNationalId, readKenyaTd1,
} from '@idswyft/shared';
import { crossValidate } from '../../../verification/cross-validator/engine.js';
import { evaluateGate2 } from '../../../verification/gates/gate2-backDocument.js';
import { buildDecisionExplanation } from '../../../verification/decisionExplanation.js';

/**
 * The older (second-generation) Kenyan ID: no expiry date, no printed nationality, a serial
 * number and an ID number on the front, a date of issue, and a back whose zone has its own layout.
 * Every value here is invented; the check digits are computed independently of the code under test.
 */
const W = [7, 3, 1];
const val = (c: string) => (c === '<' ? 0 : /\d/.test(c) ? +c : c.charCodeAt(0) - 55);
const cd = (s: string) => String([...s].reduce((a, c, i) => a + val(c) * W[i % 3], 0) % 10);
const fit = (s: string) => (s + '<'.repeat(30)).slice(0, 30);

const SERIAL = '123456780', IDNUM = '12345678', DOB = '950214', ISSUED = '190612';
const L1 = fit(`IDKYA${SERIAL}${cd(SERIAL)}<<3031<<<<<3031`);
const L2 = fit(`${DOB}${cd(DOB)}F${ISSUED}${cd(ISSUED)}<B0${IDNUM}X<<8`);
const L3 = fit('JANE<WANJIRU<DOE');
const CLEAN = [L1, L2, L3].join('\n');
/** The same zone as a phone camera reads it: fillers dropped or turned into K, a zero for an O. */
const DAMAGED = [L1.replace(/</g, ''), L2.replace(/</g, ''), 'JANESWANJIRUKDOEKKLKLKLKLKKLK'].join('\n');

describe('readKenyaLegacyMrz', () => {
  it('reads the clean zone and verifies serial, birth date and issue date', () => {
    const r = readKenyaLegacyMrz(CLEAN)!;
    expect(r.serial_number).toBe(SERIAL);
    expect(r.serial_check).toBe('verified');
    expect(r.document_number).toBe(IDNUM);
    expect(r.date_of_birth).toBe('1995-02-14');
    expect(r.date_of_issue).toBe('2019-06-12');
    expect(r.date_of_birth_check).toBe('verified');
    expect(r.issue_check).toBe('verified');
    expect(r.sex).toBe('F');
    expect(r.valid).toBe(true);
    expect(r.name_line).toContain('JANE');
  });

  it('reads the damaged zone the way the camera produces it', () => {
    const r = readKenyaLegacyMrz(DAMAGED)!;
    expect(r.document_number).toBe(IDNUM);
    expect(r.valid).toBe(true);
    expect(r.serial_number).toBe(SERIAL);
  });

  it('never treats the second date as an expiry', () => {
    const b = buildKenyaLegacyBackResult(CLEAN)!;
    expect(b.qr_payload.expiry_date).toBe('');
    expect(b.qr_payload.date_of_issue).toBe('2019-06-12');
    expect(b.qr_payload.nationality).toBe('');
    expect(b.qr_payload.document_variant).toBe('KE_GEN2');
  });

  it('withholds a field whose check digit fails instead of trusting or repairing it', () => {
    const bad = CLEAN.replace(L2, L2.replace(`${DOB}${cd(DOB)}`, `${DOB}${(Number(cd(DOB)) + 1) % 10}`));
    const b = buildKenyaLegacyBackResult(bad)!;
    expect(b.qr_payload.date_of_birth).toBe('');
    expect(b.qr_payload.mrz_unverified_fields).toContain('date_of_birth');
    expect(b.qr_payload.date_of_issue).toBe('2019-06-12');   // the other date still verifies
  });

  it('does not mistake other text, or a Maisha zone, for this card', () => {
    expect(readKenyaLegacyMrz('DISTRICT KOIBATEK DIVISION ELDAMA RAVINE')).toBeNull();
    expect(readKenyaLegacyMrz(null)).toBeNull();
    const maisha = `IDKEN${'12345678<'}${cd('12345678<')}<<<<<<<<<<<<<<<\n9602077F3503214KEN<<<<<<<<<<<0\nJANE<DOE<<<<<<<<<<<<<<<<<<<<<<`;
    expect(readKenyaLegacyMrz(maisha)).toBeNull();
    expect(readKenyaTd1(CLEAN)).toBeNull();                  // and the Maisha reader ignores this card
  });

  it('is accepted by gate 2 as a machine-readable back', () => {
    const b = buildKenyaLegacyBackResult(CLEAN)!;
    const front = { ocr: { issuing_country: 'KE' }, face_embedding: null, face_confidence: 0.9, ocr_confidence: 0.9, mrz_from_front: null } as any;
    const bk = { qr_payload: b.qr_payload, mrz_result: b.mrz_result, barcode_format: b.barcode_format, raw_barcode_data: null } as any;
    expect(evaluateGate2(bk, front, 'KE').passed).toBe(true);
  });
});

// Line structure of a real capture: the ID label is read as "SIN NUMBER" and shares a line with
// the serial number; there is no expiry date and no nationality.
const FRONT_RAW = [
  'JAMHURI YA KENYA REPUBLIC OF KENYA',
  `SERIAL NUMBER: ${SERIAL} SIN NUMBER: ${IDNUM}`,
  'FULL NAMES', 'JANE WANJIRU DOE',
  'DATE OF BIRTH', ' 14.02. 1995 SEX FEMALE DISTRICT OF BIRTH',
  'NAIROBI', 'PLACE OF ISSUE', 'KIBERA', 'DATE OF ISSUE', '12.06. 2019', "HOLDER'S SIGN.",
].join('\n');

describe('older Kenyan ID front', () => {
  const generic = () => ({ full_name: 'JANE WANJIRU DOE', name: 'JANE WANJIRU DOE', date_of_birth: '1995-02-14', document_number: '', nationality: '', sex: 'F' } as any);

  it('recovers the ID number beside the serial, the issue date and the serial, and invents no expiry', () => {
    const o = generic();
    refineKenyanNationalId(o, FRONT_RAW);
    expect(o.document_number).toBe(IDNUM);
    expect(o.serial_number).toBe(SERIAL);
    expect(o.date_of_issue).toBe('2019-06-12');
    expect(o.document_variant).toBe('KE_GEN2');
    expect(o.expiration_date).toBeUndefined();
    expect(o.nationality ?? '').toBe('');
  });

  it('does not take the 9-digit serial for the ID number when the ID is missing', () => {
    const o = generic();
    refineKenyanNationalId(o, FRONT_RAW.replace(`SIN NUMBER: ${IDNUM}`, ''));
    expect(o.document_number).toBeFalsy();
  });

  it('is not confused with a Maisha card', () => {
    const o = generic();
    refineKenyanNationalId(o, FRONT_RAW.replace('SERIAL', 'Maisha SERIAL') + '\nDATE OF EXPIRY 21.03. 2035');
    expect(o.document_variant).toBeUndefined();
    expect(o.expiration_date).toBe('2035-03-21');
  });
});

describe('older Kenyan ID, front vs back', () => {
  const front = (over: Record<string, unknown> = {}) => ({
    ocr: { full_name: 'JANE WANJIRU DOE', date_of_birth: '1995-02-14', id_number: IDNUM, expiry_date: '', nationality: '',
      serial_number: SERIAL, date_of_issue: '2019-06-12', document_variant: 'KE_GEN2', issuing_country: 'KE', ...over },
    face_embedding: null, face_confidence: 0.9, ocr_confidence: 0.9, mrz_from_front: null,
  } as any);
  const back = (text = CLEAN) => { const b = buildKenyaLegacyBackResult(text)!; return { qr_payload: b.qr_payload, mrz_result: b.mrz_result, barcode_format: b.barcode_format, raw_barcode_data: null } as any; };

  it('passes on name, ID number and birth date alone: the absent expiry and nationality cost nothing', () => {
    const r = crossValidate(front(), back());
    expect(r.verdict).toBe('PASS');
    expect(r.has_critical_failure).toBe(false);
    expect(r.document_expired).toBe(false);
  });

  it('passes the damaged-camera reading too', () => {
    expect(crossValidate(front(), back(DAMAGED)).verdict).toBe('PASS');
  });

  it('still rejects a different ID number or a different person', () => {
    expect(crossValidate(front({ id_number: '87654321' }), back()).verdict).toBe('REJECT');
    expect(crossValidate(front({ full_name: 'JOHN KAMAU MWANGI' }), back()).verdict).toBe('REJECT');
  });

  it('caps at REVIEW when the verified serial or issue date disagrees with the front', () => {
    expect(crossValidate(front({ serial_number: '999999990' }), back()).verdict).toBe('REVIEW');
    expect(crossValidate(front({ date_of_issue: '2018-06-12' }), back()).verdict).toBe('REVIEW');
  });

  it('explains absent fields as not printed, not as read failures', () => {
    const b = back();
    const xv = crossValidate(front(), b);
    const e = buildDecisionExplanation({
      status: 'manual_review',
      state: { front_extraction: front(), back_extraction: b, cross_validation: xv },
    });
    const by = Object.fromEntries(e.field_comparison.map(f => [f.field, f.outcome]));
    expect(by.expiry_date).toBe('not_on_card');
    expect(by.nationality).toBe('not_on_card');
    expect(by.id_number).toBe('match');
    expect(by.serial_number).toBe('match');
    expect(e.reasons.some(r => r.code === 'FRONT_FIELD_UNREADABLE' || r.code === 'BACK_FIELD_UNREADABLE')).toBe(false);
  });
});

describe('older Kenyan ID: failures seen on a second capture', () => {
  it('prefers the number after the ID label when the generic reader took the serial', () => {
    const raw = FRONT_RAW.replace(`SIN NUMBER: ${IDNUM}`, `ID NUMBER: ${IDNUM}`);
    const o: any = { full_name: 'JANE WANJIRU DOE', name: 'JANE WANJIRU DOE', date_of_birth: '1995-02-14', document_number: SERIAL, nationality: '' };
    refineKenyanNationalId(o, raw);
    expect(o.document_number).toBe(IDNUM);
    expect(o.serial_number).toBe(SERIAL);
  });

  it('does not replace a correct ID number', () => {
    const o: any = { full_name: 'JANE WANJIRU DOE', document_number: IDNUM };
    refineKenyanNationalId(o, FRONT_RAW.replace('SIN NUMBER', 'ID NUMBER'));
    expect(o.document_number).toBe(IDNUM);
  });

  it('reads the serial when a stray letter follows the state code on line 1', () => {
    const noisy = [L1.replace('IDKYA', 'IDKYAR'), L2, L3].join('\n');
    const r = readKenyaLegacyMrz(noisy)!;
    expect(r.serial_number).toBe(SERIAL);
    expect(r.serial_check).toBe('verified');
    expect(r.document_number).toBe(IDNUM);
  });
});

describe('older Kenyan ID: a damaged name line', () => {
  const frontOk = (over: Record<string, unknown> = {}) => ({
    ocr: { full_name: 'JANE WANJIRU DOE', date_of_birth: '1995-02-14', id_number: IDNUM, expiry_date: '', nationality: '',
      serial_number: SERIAL, date_of_issue: '2019-06-12', document_variant: 'KE_GEN2', issuing_country: 'KE', ...over },
    face_embedding: null, face_confidence: 0.9, ocr_confidence: 0.9, mrz_from_front: null,
  } as any);
  const withName = (...readings: string[]) => buildKenyaLegacyBackResult([L1, L2, ...readings].join('\n'))!;
  const asBack = (b: ReturnType<typeof withName>) => ({ qr_payload: b.qr_payload, mrz_result: b.mrz_result, barcode_format: b.barcode_format, raw_barcode_data: null } as any);
  const GARBLED = 'EANRSJIEBHCHIISDOE<<<<<<K<LLK';           // the per-line pass got the name wrong
  const NOISY_GOOD = 'JANESWANJIRU<DOEK<K<K<<K<<K<<KLKLKKLK'; // a clean reading with long trailing noise

  it('keeps a long, noisy but correct reading of the name line', () => {
    const b = withName(GARBLED, NOISY_GOOD);
    // the raw readings plus their chevron-repaired versions
    expect(b.qr_payload.mrz_name_candidates.split('|').length).toBeGreaterThanOrEqual(2);
    expect(crossValidate(frontOk(), asBack(b)).verdict).toBe('PASS');
  });

  it('sends a half-read name to review, not rejection, when ID number and birth date match', () => {
    const r = crossValidate(frontOk(), asBack(withName('JANESWANXXXXXKDOE<<<<<<<<<<<<<<<')));
    expect(r.has_critical_failure).toBe(false);
    expect(r.verdict).toBe('REVIEW');
  });

  it('still rejects a clearly different name', () => {
    const r = crossValidate(frontOk({ full_name: 'JOHN KAMAU MWANGI' }), asBack(withName('JANE<WANJIRU<DOE<<<<<<<<<<<<<<')));
    expect(r.verdict).toBe('REJECT');
  });

  it('rejects a half-read name when the ID number does not match', () => {
    const r = crossValidate(frontOk({ id_number: '87654321' }), asBack(withName('JANESWANXXXXXKDOE<<<<<<<<<<<<<<<')));
    expect(r.verdict).toBe('REJECT');
  });
});
