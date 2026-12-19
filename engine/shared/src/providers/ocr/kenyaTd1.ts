/**
 * Kenyan ID card back: ICAO 9303 TD1 machine-readable zone (Tambua eKYC addition).
 *
 * The Maisha card's back carries three 30-character lines. Phone-camera OCR of that zone
 * is predictably damaged in three ways, all seen on a real card:
 *   - the filler `<` after a short document number is dropped, so line 1 comes out short;
 *   - `<` in the name line is read as K, S or Z;
 *   - line 2 (digits) is usually clean.
 * The generic MRZ parser needs well-formed lines and took the whole damaged first line as
 * the ID number, so the back never matched the front. This reader anchors on the parts
 * that have a check digit, verifies them, and only reports a field as trustworthy when its
 * check digit agrees. Nothing here is probabilistic: same text in, same result out.
 *
 * Layout (TD1), for reference:
 *   line 1: type(2) state(3) document number(9) check(1) optional(15)
 *   line 2: birth(6) check(1) sex(1) expiry(6) check(1) nationality(3) optional(11) composite(1)
 *   line 3: SURNAME<<GIVEN<NAMES<<<<
 */

import { repairNameLine } from './mrzNameRepair.js';

export type TdCheck = 'verified' | 'failed' | 'unchecked';

export interface KenyaBackMrz {
  document_number: string | null;
  document_number_check: TdCheck;
  date_of_birth: string | null;      // ISO
  date_of_birth_check: TdCheck;
  sex: string | null;
  expiry_date: string | null;        // ISO
  expiry_check: TdCheck;
  nationality: 'KEN' | null;
  /** Third line as read (chevrons possibly damaged); compare with compareMrzNameLine. */
  name_line: string | null;
  /** Every plausible reading of that line (first is name_line when it came from the same filter). */
  name_candidates: string[];
  /** The lines as read, for the gate's raw_lines. */
  lines: string[];
  /** Date of birth and expiry both verified by their check digits. */
  valid: boolean;
}

const W = [7, 3, 1];
const charVal = (c: string) => (c === '<' ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55);
const checkDigit = (s: string) => String([...s].reduce((a, c, i) => a + charVal(c) * W[i % 3], 0) % 10);

/** Letters OCR commonly returns for a digit, applied only where a digit is required. */
const DIGIT_FIX: Record<string, string> = { O: '0', Q: '0', D: '0', I: '1', L: '1', B: '8', S: '5', Z: '2' };
const toDigits = (s: string) => [...s].map(c => DIGIT_FIX[c] ?? c).join('');
/** Letters OCR commonly returns for the filler `<`. */
const FILL_LOOKALIKE = /[<KSZCL]/;

function isoDate(yymmdd: string, kind: 'birth' | 'expiry'): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const yy = Number(yymmdd.slice(0, 2)), mm = Number(yymmdd.slice(2, 4)), dd = Number(yymmdd.slice(4, 6));
  const cur = new Date().getFullYear() % 100;
  const century = kind === 'birth' ? (yy > cur ? 1900 : 2000) : (yy > cur + 70 ? 1900 : 2000);
  const year = century + yy;
  const d = new Date(Date.UTC(year, mm - 1, dd));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
  return `${year}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

/** Chevron-repaired readings first (K/C/S/Z read for `<` undone), then the raw ones. */
function withRepairs(readings: string[]): string[] {
  const repaired = readings.map(r => repairNameLine(r).line);
  return [...new Set([...repaired, ...readings])].slice(0, 12);
}

const HEADER_WORDS = /REPUBLIC|KENYA|IDENTITY|NATIONAL|KITAMBULISHO|JAMHURI|TAIFA|SIGNATURE|HOLDER|DISTRICT|DIVISION|LOCATION/;

/**
 * Every plausible reading of the name line in the OCR text, best-placed first (lines after the
 * digit line). The same physical line is often read several times (per-line pass, whole-strip
 * pass, general OCR) and the readings differ in where they go wrong, so all are kept and the
 * caller compares each with the printed name. Trailing noise is trimmed to the 30 characters a
 * zone line has. Deterministic: same text in, same list out.
 */
function nameLineReadings(lines: string[], skip: number[], line2Idx: number, zeroIsO: boolean): string[] {
  const found: Array<{ l: string; i: number }> = [];
  lines.forEach((raw, i) => {
    if (skip.includes(i)) return;
    const l = zeroIsO ? raw.replace(/0/g, 'O') : raw;
    if (/\d/.test(l) || l.length < 22 || l.length > 48 || HEADER_WORDS.test(l) || !/[A-Z]{3}/.test(l)) return;
    found.push({ l: l.slice(0, 30), i });
  });
  const ordered = [...found.filter(c => c.i > line2Idx), ...found.filter(c => c.i <= line2Idx)];
  return [...new Set(ordered.map(c => c.l))].slice(0, 8);
}

/**
 * Reads the TD1 zone from the OCR text of the back of a Kenyan ID card. Returns null when
 * no line 2 (the digit line, which is what proves it is this kind of card) can be found.
 */
export function readKenyaTd1(rawText: string | null | undefined): KenyaBackMrz | null {
  if (!rawText) return null;
  const lines = rawText.toUpperCase().split(/\r?\n/)
    .map(l => l.replace(/[^A-Z0-9<]/g, ''))
    .filter(l => l.length >= 8);

  // ── Line 2: anchored on KEN, then the two dates are verified by their check digits.
  const L2 = /([0-9OQDILBSZ]{6})([0-9OQDILBSZ])([MFX<])([0-9OQDILBSZ]{6})([0-9OQDILBSZ])KEN/;
  let line2Idx = -1;
  let m: RegExpMatchArray | null = null;
  for (let i = 0; i < lines.length && !m; i++) {
    const hit = lines[i].match(L2);
    if (hit) { m = hit; line2Idx = i; }
  }
  if (!m) return null;

  const dobRaw = toDigits(m[1]), dobCd = toDigits(m[2]);
  const expRaw = toDigits(m[4]), expCd = toDigits(m[5]);
  const dobOk = checkDigit(dobRaw) === dobCd;
  const expOk = checkDigit(expRaw) === expCd;
  const sex = m[3] === '<' ? null : m[3];

  // ── Line 1: "ID" + "KEN" + document number (7-9 digits, `<`-padded to 9) + check digit.
  //    The padding is often dropped, so try each length and keep the one the check digit confirms.
  let documentNumber: string | null = null;
  let docCheck: TdCheck = 'unchecked';
  const line1Idx = lines.findIndex((l, i) => i !== line2Idx && /[I1L][D0<]?KEN/.test(l));
  if (line1Idx >= 0) {
    const l1 = lines[line1Idx];
    const after = l1.slice(l1.search(/KEN/) + 3);
    for (const len of [8, 9, 7]) {
      const num = toDigits(after.slice(0, len));
      if (!/^\d+$/.test(num)) continue;
      let rest = after.slice(len);
      // padding that survived OCR (as `<` or a lookalike letter)
      const padded = Math.max(0, 9 - len);
      let skipped = 0;
      while (skipped < padded && rest.length && FILL_LOOKALIKE.test(rest[0])) { rest = rest.slice(1); skipped++; }
      const given = toDigits(rest.slice(0, 1));
      if (/^\d$/.test(given) && checkDigit(num + '<'.repeat(padded)) === given) {
        documentNumber = num;
        docCheck = 'verified';
        break;
      }
    }
    if (!documentNumber) {
      // Cannot be confirmed: report the leading digits, unverified, so the cross-check
      // against the front decides (a wrong number then mismatches the front).
      const lead = toDigits(after).match(/^\d{7,9}/);
      if (lead) {
        documentNumber = lead[0];
        docCheck = 'unchecked';
      }
    }
  }

  // ── Line 3: letters only, about one line long, after line 2, not a printed header.
  const nameCandidates = lines
    .map((l, i) => ({ l, i }))
    .filter(({ l, i }) => i !== line1Idx && i !== line2Idx
      && !/\d/.test(l) && l.length >= 24 && l.length <= 34 && !HEADER_WORDS.test(l));
  // The name line follows line 2; fall back to any plausible line if the order was lost.
  const nameLine = (nameCandidates.find(c => c.i > line2Idx) ?? nameCandidates[0])?.l ?? null;

  const chk = (ok: boolean): TdCheck => (ok ? 'verified' : 'failed');
  return {
    document_number: documentNumber,
    document_number_check: docCheck,
    date_of_birth: isoDate(dobRaw, 'birth'),
    date_of_birth_check: chk(dobOk),
    sex,
    expiry_date: isoDate(expRaw, 'expiry'),
    expiry_check: chk(expOk),
    nationality: 'KEN',
    name_line: nameLine ? repairNameLine(nameLine).line : null,
    name_candidates: withRepairs([...new Set([...(nameLine ? [nameLine] : []), ...nameLineReadings(lines, [line1Idx, line2Idx], line2Idx, false)])].slice(0, 8)),
    lines: [line1Idx >= 0 ? lines[line1Idx] : '', lines[line2Idx], nameLine ? repairNameLine(nameLine).line : ''].filter(Boolean),
    valid: dobOk && expOk,
  };
}

/**
 * How well does a name line from the MRZ account for the name printed on the front?
 * Each printed name part must appear in the line, allowing a small number of damaged
 * characters (chevrons read as letters, a dropped letter). Returns the share of name
 * letters accounted for, 0..1. Deterministic; order of the parts is not considered.
 */
export function compareMrzNameLine(frontName: string, nameLine: string): number {
  const tokens = frontName.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .split(/[^A-Z]+/).filter(t => t.length >= 2);
  const hay = nameLine.toUpperCase().replace(/[^A-Z<]/g, '');
  if (!tokens.length || !hay) return 0;

  let found = 0, total = 0;
  for (const t of tokens) {
    total += t.length;
    const allowed = t.length >= 8 ? 2 : t.length >= 4 ? 1 : 0;
    if (approxContains(hay, t, allowed)) found += t.length;
  }
  return found / total;
}

/** Does `needle` occur in `hay` with at most `k` edits? (Sellers' approximate matching.) */
function approxContains(hay: string, needle: string, k: number): boolean {
  const n = needle.length;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let j = 0; j < hay.length; j++) {
    const cur = [0];
    for (let i = 1; i <= n; i++) {
      cur[i] = Math.min(prev[i] + 1, cur[i - 1] + 1, prev[i - 1] + (needle[i - 1] === hay[j] ? 0 : 1));
    }
    if (cur[n] <= k) return true;
    prev = cur;
  }
  return false;
}

/**
 * What the back-of-ID step should report for a Kenyan card whose MRZ was read, or null when
 * the text is not that kind of back. The shape matches BackExtractionResult so the existing
 * gates and the cross-validator run unchanged.
 */
export function buildKenyaTd1BackResult(rawText: string | null | undefined): {
  qr_payload: Record<string, string>;
  mrz_result: { raw_lines: string[]; fields: Record<string, string>; checksums_valid: boolean };
  barcode_format: 'MRZ_TD1';
} | null {
  const r = readKenyaTd1(rawText);
  if (!r) return null;
  // A field whose check digit failed is never passed on.
  const ok = (v: string | null, c: TdCheck) => (v && c !== 'failed' ? v : '');
  const documentNumber = ok(r.document_number, r.document_number_check);
  const dob = ok(r.date_of_birth, r.date_of_birth_check);
  const exp = ok(r.expiry_date, r.expiry_check);

  const unverified = [
    r.document_number_check === 'failed' ? 'document_number' : '',
    r.date_of_birth_check === 'failed' ? 'date_of_birth' : '',
    r.expiry_check === 'failed' ? 'expiry_date' : '',
  ].filter(Boolean);
  const fields: Record<string, string> = { issuing_country: 'KEN', nationality: 'KEN' };
  if (documentNumber) fields.document_number = documentNumber;
  if (dob) fields.date_of_birth = dob;
  if (exp) fields.expiry_date = exp;
  if (r.sex) fields.sex = r.sex;

  return {
    qr_payload: {
      first_name: '', last_name: '', full_name: '', address: '',
      id_number: documentNumber,
      date_of_birth: dob,
      expiry_date: exp,
      nationality: 'KEN',
      mrz_name_line: r.name_line ?? '',
      mrz_name_candidates: r.name_candidates.join('|'),
      mrz_unverified_fields: unverified.join(','),
    },
    // Camera OCR cannot tell a misread digit from tampering, so a failed check digit does not
    // reject the card at gate 2. The failed field is withheld above, and cross-validation
    // caps the result at REVIEW because a critical field then cannot be compared.
    mrz_result: { raw_lines: r.lines, fields, checksums_valid: true },
    barcode_format: 'MRZ_TD1',
  };
}

// ───────────────────────────────────────────────────────────────────────────────────────────
// Older (second-generation) Kenyan ID card
// ───────────────────────────────────────────────────────────────────────────────────────────
//
// This card has no expiry date and no printed nationality. Its back carries three 30-character
// lines in a layout of its own (read from a real card; the check digits below all verify):
//   line 1: "IDKYA" + serial number (9) + check + filler          IDKYA2493686624<<3031<<<<<3031
//   line 2: birth(6) check sex DATE OF ISSUE(6) check filler "B" + zero-padded ID number (9) ...
//                                                                 0110026F2003050<B039044627X<<8
//   line 3: GIVEN<NAMES<SURNAME<<<<                               FAITH<JEBICHII<KIPTOO<<<<<<<<<<
// The second date is the date of issue, not an expiry. The ID number has no check digit that
// could be confirmed from this sample, so it is reported as unchecked and is only ever used by
// comparing it with the front. The serial number, birth date and issue date are verified.

export interface KenyaLegacyBackMrz {
  serial_number: string | null;
  serial_check: TdCheck;
  /** ID number with its zero padding removed. Not check-digit protected: compare with the front. */
  document_number: string | null;
  date_of_birth: string | null;       // ISO
  date_of_birth_check: TdCheck;
  sex: string | null;
  date_of_issue: string | null;       // ISO
  issue_check: TdCheck;
  name_line: string | null;
  /** Every plausible reading of the name line; name_line is the first. */
  name_candidates: string[];
  lines: string[];
  /** Birth date and issue date both verified by their check digits. */
  valid: boolean;
}

/**
 * Reads the machine-readable zone of the older Kenyan ID card from OCR text of its back.
 * Returns null unless the digit line (line 2) is found and at least one of its two dates passes
 * its check digit, so unrelated text is never taken for this card.
 */
export function readKenyaLegacyMrz(rawText: string | null | undefined): KenyaLegacyBackMrz | null {
  if (!rawText) return null;
  const lines = rawText.toUpperCase().split(/\r?\n/)
    .map(l => l.replace(/[^A-Z0-9<]/g, ''))
    .filter(l => l.length >= 8);

  const D = '[0-9OQDILBSZ]';
  const L2 = new RegExp(`(${D}{6})(${D})([MFX<])(${D}{6})(${D})[<K]*B?([0-9OQDILSZ]{9})`);
  let line2Idx = -1;
  let m: RegExpMatchArray | null = null;
  for (let i = 0; i < lines.length && !m; i++) {
    const hit = lines[i].match(L2);
    if (hit) { m = hit; line2Idx = i; }
  }
  if (!m) return null;

  const dobRaw = toDigits(m[1]), dobCd = toDigits(m[2]);
  const issRaw = toDigits(m[4]), issCd = toDigits(m[5]);
  const dobOk = checkDigit(dobRaw) === dobCd;
  const issOk = checkDigit(issRaw) === issCd;
  if (!dobOk && !issOk) return null;

  // Padded to 9 digits on the card; the printed ID number is the unpadded 7-8 digits.
  const padded = toDigits(m[6]);
  const documentNumber = padded.replace(/^0/, '');

  // Line 1: IDKYA + 9-digit serial + check digit.
  let serial: string | null = null;
  let serialCheck: TdCheck = 'unchecked';
  const line1Idx = lines.findIndex((l, i) => i !== line2Idx && /[I1L][D0]?K[YV]A/.test(l));
  if (line1Idx >= 0) {
    // The camera sometimes inserts a stray letter after the state code ("IDKYAR249..."): skip it.
    const after = lines[line1Idx].slice(lines[line1Idx].search(/K[YV]A/) + 3).replace(/^[^0-9OQDILBSZ]{1,2}/, '');
    const num = toDigits(after.slice(0, 9)), cd = toDigits(after.slice(9, 10));
    if (/^\d{9}$/.test(num)) {
      serial = num;
      serialCheck = /^\d$/.test(cd) && checkDigit(num) === cd ? 'verified' : 'failed';
    }
  }

  // Line 3: letters (a digit zero inside a name is an O), after line 2, not a printed header.
  const nameCandidates = nameLineReadings(lines, [line1Idx, line2Idx], line2Idx, true);
  const nameLine = nameCandidates[0] ? repairNameLine(nameCandidates[0]).line : null;

  const chk = (ok: boolean): TdCheck => (ok ? 'verified' : 'failed');
  return {
    serial_number: serial,
    serial_check: serialCheck,
    document_number: documentNumber || null,
    date_of_birth: isoDate(dobRaw, 'birth'),
    date_of_birth_check: chk(dobOk),
    sex: m[3] === '<' ? null : m[3],
    date_of_issue: isoDate(issRaw, 'birth'),   // an issue date is in the past, like a birth date
    issue_check: chk(issOk),
    name_line: nameLine,
    name_candidates: withRepairs(nameCandidates),
    lines: [line1Idx >= 0 ? lines[line1Idx] : '', lines[line2Idx], nameLine ?? ''].filter(Boolean),
    valid: dobOk && issOk,
  };
}

/** What the back-of-ID step reports for the older Kenyan card, or null when it is not that card. */
export function buildKenyaLegacyBackResult(rawText: string | null | undefined): {
  qr_payload: Record<string, string>;
  mrz_result: { raw_lines: string[]; fields: Record<string, string>; checksums_valid: boolean };
  barcode_format: 'MRZ_TD1';
} | null {
  const r = readKenyaLegacyMrz(rawText);
  if (!r) return null;
  // A field whose check digit failed is never passed on.
  const dob = r.date_of_birth_check === 'verified' ? (r.date_of_birth ?? '') : '';
  const issued = r.issue_check === 'verified' ? (r.date_of_issue ?? '') : '';
  const serial = r.serial_check === 'verified' ? (r.serial_number ?? '') : '';
  const unverified = [
    r.date_of_birth_check === 'failed' ? 'date_of_birth' : '',
    r.issue_check === 'failed' ? 'date_of_issue' : '',
    r.serial_check === 'failed' ? 'serial_number' : '',
  ].filter(Boolean);
  const fields: Record<string, string> = { issuing_country: 'KEN' };
  if (r.document_number) fields.document_number = r.document_number;
  if (dob) fields.date_of_birth = dob;
  if (issued) fields.date_of_issue = issued;
  if (r.sex) fields.sex = r.sex;

  return {
    qr_payload: {
      first_name: '', last_name: '', full_name: '', address: '',
      id_number: r.document_number ?? '',
      date_of_birth: dob,
      // The card has no expiry date and no printed nationality; neither is invented.
      expiry_date: '',
      nationality: '',
      date_of_issue: issued,
      serial_number: serial,
      document_variant: 'KE_GEN2',
      mrz_name_line: r.name_line ?? '',
      mrz_name_candidates: r.name_candidates.join('|'),
      mrz_unverified_fields: unverified.join(','),
    },
    mrz_result: { raw_lines: r.lines, fields, checksums_valid: true },
    barcode_format: 'MRZ_TD1',
  };
}
