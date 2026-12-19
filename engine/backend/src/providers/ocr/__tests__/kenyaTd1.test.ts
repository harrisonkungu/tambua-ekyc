import { describe, it, expect } from 'vitest';
import { readKenyaTd1, compareMrzNameLine, buildKenyaTd1BackResult } from '@idswyft/shared';
import { crossValidate } from '../../../verification/cross-validator/engine.js';
import { evaluateGate2 } from '../../../verification/gates/gate2-backDocument.js';

// ICAO check digit, computed independently of the code under test.
const W = [7, 3, 1];
const val = (c: string) => (c === '<' ? 0 : /\d/.test(c) ? +c : c.charCodeAt(0) - 55);
const cd = (s: string) => String([...s].reduce((a, c, i) => a + val(c) * W[i % 3], 0) % 10);
const pad = (s: string, n: number) => (s + '<'.repeat(n)).slice(0, n);

const NUM = '12345678', DOB = '960620', EXP = '350321';

/** The three TD1 lines as the card prints them (invented values). */
function lines(o: { num?: string; dob?: string; exp?: string; badDob?: boolean; name?: string } = {}) {
  const num = o.num ?? NUM, dob = o.dob ?? DOB, exp = o.exp ?? EXP;
  const doc = pad(num, 9);
  const l1 = pad(`IDKEN${doc}${cd(doc)}213<4732`, 30);
  const dobCd = o.badDob ? String((+cd(dob) + 4) % 10) : cd(dob);
  const l2 = pad(`${dob}${dobCd}M${exp}${cd(exp)}KEN70587793002`, 29) + '4';
  const l3 = pad(o.name ?? 'DOE<<JANE<WANJIRU', 30);
  return [l1, l2, l3];
}
/** What phone OCR produced on a real card: line-1 filler dropped, chevrons read as K/S/Z. */
function damaged(ls: string[]) {
  const l1 = ls[0].replace(/<+/g, m => (m.length > 3 ? '' : '')).replace('<', '');
  const l3 = ls[2].replace(/<<(?=[A-Z])/, 'SK').replace(/<(?=[A-Z])/g, 'K').replace(/<+$/, m => 'K'.repeat(m.length - 2) + 'ZZ');
  return [l1, ls[1], l3];
}
const text = (ls: string[], extra = 'DISTRICT NAIROBI\nHOLDER SIGNATURE\n') => `${extra}${ls.join('\n')}`;

describe('readKenyaTd1', () => {
  it('reads a clean card and verifies number, birth date and expiry by check digit', () => {
    const r = readKenyaTd1(text(lines()))!;
    expect(r).toMatchObject({
      document_number: NUM, document_number_check: 'verified',
      date_of_birth: '1996-06-20', date_of_birth_check: 'verified',
      expiry_date: '2035-03-21', expiry_check: 'verified',
      nationality: 'KEN', sex: 'M', valid: true,
    });
  });

  it('reads the card as phone OCR actually returns it (dropped filler, chevrons read as letters)', () => {
    const d = damaged(lines());
    expect(d[0].length).toBeLessThan(30);           // line 1 really is short
    expect(d[2]).not.toContain('<');                // line 3 really has no chevrons left
    const r = readKenyaTd1(text(d))!;
    expect(r.document_number).toBe(NUM);
    expect(r.document_number_check).toBe('verified');
    expect(r.valid).toBe(true);
    // The damaged chevron tail (KKKK..ZZ) is repaired to `<`; the SK / K inside the name are
    // ambiguous without the printed name and stay as read (the cross-validator repairs those).
    expect(r.name_line).toBe(d[2].replace(/K{2,}.*$/, m => '<'.repeat(m.length)));
    expect(r.name_candidates).toContain(d[2]);   // the raw reading is still kept
  });

  it('finds the right number length when padding is dropped for 7- and 9-digit numbers', () => {
    for (const num of ['1234567', '123456789']) {
      const r = readKenyaTd1(text(damaged(lines({ num }))))!;
      expect(r.document_number).toBe(num);
      expect(r.document_number_check).toBe('verified');
    }
  });

  it('withholds a date of birth whose check digit fails and cannot be explained by one misread digit', () => {
    const r = readKenyaTd1(text(lines({ badDob: true })))!;
    expect(r.date_of_birth_check).toBe('failed');
    expect(r.valid).toBe(false);
    const built = buildKenyaTd1BackResult(text(lines({ badDob: true })))!;
    expect(built.qr_payload.date_of_birth).toBe('');
    expect(built.qr_payload.mrz_unverified_fields).toBe('date_of_birth');
  });

  it('never "repairs" a failed check digit into a different valid-looking value', () => {
    // A digit swap can satisfy the check digit by coincidence, so a failed field is
    // withheld and never silently corrected (that would let tampering look verified).
    const l = lines();
    l[1] = l[1].replace('9606209', '9608209');
    const r = readKenyaTd1(text(l))!;
    expect(r.date_of_birth_check).toBe('failed');
    expect(buildKenyaTd1BackResult(text(l))!.qr_payload.date_of_birth).toBe('');
  });

  it('repairs letters read for digits in the digit line (O for 0, I for 1)', () => {
    const l = lines();
    l[1] = l[1].replace('960620', '96O62O');
    expect(readKenyaTd1(text(l))!.date_of_birth).toBe('1996-06-20');
  });

  it('reports an unconfirmable number as unchecked, never as verified', () => {
    const l = lines();
    l[0] = 'IDKEN' + '99999999' + '7' + '213K4732';     // wrong check digit
    const r = readKenyaTd1(text(l))!;
    expect(r.document_number_check).not.toBe('verified');
  });

  it('returns null for text that is not a Kenyan ID back', () => {
    expect(readKenyaTd1('REPUBLIC OF KENYA\nNATIONAL IDENTITY CARD')).toBeNull();
    expect(readKenyaTd1(undefined)).toBeNull();
    // a UK-style line 2: nationality GBR
    expect(readKenyaTd1('9606209M3503214GBR705877930024')).toBeNull();
  });

  it('does not mistake a printed header for the name line', () => {
    const r = readKenyaTd1(text(damaged(lines()), 'REPUBLICOFKENYAXXXXXXXXXXXXXXXXXXXX\n'))!;
    expect(r.name_line).not.toMatch(/REPUBLIC/);
  });
});

describe('compareMrzNameLine', () => {
  const line = damaged(lines())[2];
  it('accounts for every printed name part despite the damaged chevrons', () => {
    expect(compareMrzNameLine('JANE WANJIRU DOE', line)).toBe(1);
    expect(compareMrzNameLine('Doe, Jane Wanjiru', line)).toBe(1);
  });
  it('tolerates one damaged letter in a longer part', () => {
    expect(compareMrzNameLine('JANE WANJIRV DOE', line)).toBe(1);
  });
  it('scores a different person low', () => {
    expect(compareMrzNameLine('PETER OTIENO ODHIAMBO', line)).toBeLessThan(0.3);
  });
  it('is 0 for empty inputs', () => {
    expect(compareMrzNameLine('', line)).toBe(0);
    expect(compareMrzNameLine('JANE DOE', '')).toBe(0);
  });
});

describe('Kenyan back through gate 2 and cross-validation', () => {
  const front = (over: any = {}): any => ({
    ocr: { full_name: 'JANE WANJIRU DOE', id_number: NUM, date_of_birth: '1996-06-20', expiry_date: '2035-03-21', nationality: 'KEN', issuing_country: 'KE', ...over },
    face_embedding: null, face_confidence: 0, ocr_confidence: 0.9, mrz_from_front: null,
  });
  const back = (ls: string[]): any => {
    const b = buildKenyaTd1BackResult(text(ls))!;
    return { qr_payload: b.qr_payload, mrz_result: b.mrz_result, barcode_format: b.barcode_format, raw_barcode_data: null };
  };

  it('the same person on both sides passes cross-validation, from a damaged read', () => {
    const r = crossValidate(front(), back(damaged(lines())));
    expect(r.has_critical_failure).toBe(false);
    expect(r.verdict).toBe('PASS');
    expect(evaluateGate2(back(damaged(lines())), front(), 'KE').passed).toBe(true);
  });

  it('a different ID number on the back is a critical mismatch', () => {
    const r = crossValidate(front({ id_number: '87654321' }), back(damaged(lines())));
    expect(r.has_critical_failure).toBe(true);
    expect(r.verdict).toBe('REJECT');
  });

  it('a different name on the front is a critical mismatch', () => {
    const r = crossValidate(front({ full_name: 'PETER OTIENO ODHIAMBO' }), back(damaged(lines())));
    expect(r.has_critical_failure).toBe(true);
  });

  it('a different date of birth is a critical mismatch', () => {
    expect(crossValidate(front({ date_of_birth: '1990-01-01' }), back(damaged(lines()))).has_critical_failure).toBe(true);
  });

  it('an unverifiable date of birth is never a PASS: not rejected at gate 2 (camera OCR), but capped at REVIEW', () => {
    const bk = back(damaged(lines({ badDob: true })));
    expect(evaluateGate2(bk, front(), 'KE').passed).toBe(true);
    const r = crossValidate(front(), bk);
    expect(r.has_critical_failure).toBe(false);
    expect(r.verdict).toBe('REVIEW');
  });

  it('a back whose verified fields disagree with the front is still rejected', () => {
    const r = crossValidate(front({ id_number: '87654321' }), back(damaged(lines({ badDob: true }))));
    expect(r.has_critical_failure).toBe(true);
    expect(r.verdict).toBe('REJECT');
  });

  it('an unreadable name line caps the verdict at REVIEW instead of rejecting a genuine card', () => {
    const ls = damaged(lines());
    ls[2] = '';
    const r = crossValidate(front(), back(ls));
    expect(r.has_critical_failure).toBe(false);
    expect(r.verdict).toBe('REVIEW');
  });

  it('an unreadable ID number line also only reaches REVIEW', () => {
    const ls = damaged(lines());
    ls[0] = 'XXXX';
    const r = crossValidate(front(), back(ls));
    expect(r.has_critical_failure).toBe(false);
    expect(['REVIEW']).toContain(r.verdict);
  });
});

import { refineKenyanNationalId, kenyanBackTextScore } from '@idswyft/shared';
describe('Kenyan front: ID number glued to the next label', () => {
  it('reads "ID NUMBER 12345678DATE OF EXPIRY" as 12345678', () => {
    const ocr: any = {};
    refineKenyanNationalId(ocr, 'JAMHURI YA KENYA\nID NUMBER 12345678DATE OF EXPIRY 21.03.2035');
    expect(ocr.document_number).toBe('12345678');
  });
  it('never takes more than 9 digits', () => {
    const ocr: any = {};
    refineKenyanNationalId(ocr, 'JAMHURI YA KENYA\nID NUMBER 1234567890123');
    expect(ocr.document_number).toBeUndefined();
  });
});

describe('Kenyan front: nationality cell polluted by neighbouring text', () => {
  it('reduces "F KEN 20.06.1996" to KEN, and leaves a clean value alone', () => {
    const dirty: any = { nationality: 'F KEN 20.06.1996' };
    refineKenyanNationalId(dirty, 'JAMHURI YA KENYA');
    expect(dirty.nationality).toBe('KEN');
    const clean: any = { nationality: 'KEN' };
    refineKenyanNationalId(clean, 'JAMHURI YA KENYA');
    expect(clean.nationality).toBe('KEN');
  });
});

describe('Kenyan Maisha front: label-above-value layout as a phone camera reads it', () => {
  // Same line structure as a real capture: truncated "ID NUMBE" label, value on the next line,
  // the given name sharing a line with the next labels and the sex misread (MALE -> MALI).
  const RAW = [
    'JAMHURIYA KENYA KITAMBULISHO CHA TAIFA', 'REPUBLIC OF KENYA 50 NATIONAL IDENTITY CARD', '0',
    'SURNAME', 'DOE', 'GIVEN NAME',
    ' JANE WANJIRU SEX NATIONALITY DATE OF BIRTH MALI F KEN 20.06.1996',
    'PLACE OF BIRTH', 'MURANGA SOUTH', 'ID NUMBE', '12345678', 'Maisha DATE OF EXPIRY', '21.03. 2035 NAMBA',
    'PLACE OF ISSUE', 'HDM KIBERA',
  ].join('\n');
  const generic = () => ({
    full_name: 'JANE WANJIRU MALI F KEN DOE', name: 'JANE WANJIRU MALI F KEN DOE',
    date_of_birth: '1996-06-20', document_number: '', nationality: 'KEN', sex: 'F',
  } as any);

  it('recovers ID number, expiry, name and sex that the generic reader lost or mangled', () => {
    const o = generic();
    refineKenyanNationalId(o, RAW);
    expect(o.document_number).toBe('12345678');
    expect(o.expiration_date).toBe('2035-03-21');
    expect(o.full_name).toBe('JANE WANJIRU DOE');
    expect(o.name).toBe('JANE WANJIRU DOE');
    expect(o.sex).toBe('M');
    expect(o.nationality).toBe('KEN');
    expect(o.date_of_birth).toBe('1996-06-20');
  });

  it('does not use the 9-digit vertical serial number as the ID number', () => {
    const o = generic();
    refineKenyanNationalId(o, RAW.replace('ID NUMBE\n12345678\n', '') + '\n705877930');
    expect(o.document_number).toBeFalsy();   // an unlabelled 9-digit line is the serial, not the ID
  });

  it('refuses to guess an ID number when two standalone 8-digit lines compete', () => {
    const o = generic();
    refineKenyanNationalId(o, RAW.replace('ID NUMBE\n', '') + '\n87654321');
    expect(o.document_number).toBeFalsy();
  });

  it('leaves a clean, plausible name alone', () => {
    const o: any = { full_name: 'JANE WANJIRU DOE', name: 'JANE WANJIRU DOE', document_number: '12345678', nationality: 'KEN' };
    refineKenyanNationalId(o, RAW);
    expect(o.full_name).toBe('JANE WANJIRU DOE');
  });

  it('reads FEMALE as F', () => {
    const o = generic();
    refineKenyanNationalId(o, RAW.replace('MALI F', 'FEMALE'));
    expect(o.sex).toBe('F');
  });
});

describe('refineKenyanNationalId — Maisha front as phone OCR really reads it (invented values)', () => {
  const run = (raw: string) => { const ocr: any = {}; refineKenyanNationalId(ocr, raw); return ocr; };
  const FUTURE = '29.01.2036';

  it('reads the number when the label lost its I ("D NUMBER") and the number is glued to the logo', () => {
    const o = run(`SURNAME\nDOE\nGIVEN NAME JANE\nMALE SEX NATIONALITY\nKEN 12.10.2006\nPLACE OF BIRTH\nNAIROBI\nD NUMBER\n106541913 Maisha\nDATE OF EXPIRY\n${FUTURE} NAMBA\nPLACE OF ISSUE\nNAIROBI`);
    expect(o.document_number).toBe('106541913');
  });

  it('reads the number when the label is "(D NUMBER" or "1D NUMBER"', () => {
    expect(run('(D NUMBER\n992444222 Maisha\nDATE OF EXPIRY\n29.01.2036').document_number).toBe('992444222');
    expect(run('1D NUMBER 135746223\nDATE OF EXPIRY 29.01.2036').document_number).toBe('135746223');
  });

  it('with no label at all, takes the 9 digits printed directly above DATE OF EXPIRY', () => {
    const o = run(`SURNAME\nDOE\nPLACE OF BIRTH\nNAIROBI\n135746223\nDATE OF EXPIRY\n${FUTURE}\nNAMBA`);
    expect(o.document_number).toBe('135746223');
  });

  it('does not take a 9-digit number that is not directly above the expiry label', () => {
    const o = run(`259928435\nSURNAME\nDOE\nPLACE OF BIRTH\nNAIROBI\nDATE OF EXPIRY\n${FUTURE}`);
    expect(o.document_number).toBeUndefined();
  });

  it('the label fix does not fire on other words ending in D or on the serial label', () => {
    // "SERIAL NUMBER 249368662" has no D before NUMBER; "GUARD NUMBER" must not count.
    expect(run('GUARD NUMBER 123456789\nDATE OF ISSUE 05.03.2020').document_number).toBeUndefined();
    expect(run('SERIAL NUMBER 249368662\nDATE OF ISSUE 05.03.2020\nID NUMBER 39044627').document_number).toBe('39044627');
  });

  it('reads an expiry date whose separator came out as a comma', () => {
    expect(run('DATE OF EXPIRY\n29,01.2036 NAMBA').expiration_date).toBe('2036-01-29');
  });

  it('still prefers a labelled number over the above-expiry fallback', () => {
    expect(run('ID NUMBER 111222333\n444555666\nDATE OF EXPIRY 29.01.2036').document_number).toBe('111222333');
  });
});

describe('kenyanBackTextScore — picks the right-way-up reading', () => {
  it('scores an upright older-card side high', () => {
    const t = 'JAMHURI YA KENYA REPUBLIC OF KENYA\nSERIAL NUMBER: 123456789 ID NUMBER: 12345678\nFULL NAMES\nJANE DOE\nDATE OF BIRTH 01.01.1990\nPLACE OF ISSUE NAIROBI\nDATE OF ISSUE 02.05.2017';
    expect(kenyanBackTextScore(t)).toBeGreaterThanOrEqual(6);
  });
  it('scores a Maisha back with a TD1 line and county labels high', () => {
    expect(kenyanBackTextScore('COUNTY\nSUB-COUNTY\nPRINCIPAL REGISTRAR\'S SIGN.\nIDKEN123456789<0')).toBeGreaterThanOrEqual(3);
  });
  it('scores garbled upside-down text near zero', () => {
    expect(kenyanBackTextScore('\\xx#T## ##\n#xxx# ## #v#\n\\xxx#T#xxx\nxxxx xxxxxxx')).toBeLessThan(2);
  });
  it('handles empty input', () => {
    expect(kenyanBackTextScore(null)).toBe(0);
    expect(kenyanBackTextScore('')).toBe(0);
  });
});
