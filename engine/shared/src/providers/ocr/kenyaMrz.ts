/**
 * Kenyan document checks (Tambua eKYC addition).
 *
 * Deterministic, pure and PII-free in its output: no field values are ever put in a
 * check's `detail`, only codes and field names, so the report is safe to log.
 *
 *  - classifyKenyanDocument: which Kenyan document this text looks like.
 *  - evaluateKenyanMrz:      ICAO 9303 check digits (via the tolerant reader's result)
 *                            plus Kenya-specific rules, and a cross-check of the printed
 *                            fields against the MRZ.
 *  - buildKenyanMrzReport:   convenience wrapper: raw OCR text in, report out.
 */

import { readMrzFromText, type MrzReading } from './mrzReader.js';
import { isLikelyKenyanDocument } from './internationalIdFormats.js';

// ── Document variants ───────────────────────────────────────────────────────

export type KenyaDocumentVariant =
  | 'passport'
  | 'maisha_card'
  | 'legacy_id'
  | 'driving_licence'
  | 'alien_id'
  | 'refugee_id'
  | 'military_id';

const KE_NATIONAL_ID_FIELDS = /ID\s*NUMBER|SERIAL\s*NUMBER|FULL\s*NAMES|DISTRICT\s+OF\s+BIRTH|NATIONAL\s+IDENTITY\s+CARD|KITAMBULISHO/i;

/**
 * Best guess at the Kenyan document type from OCR text. Returns null when the text
 * does not look Kenyan at all. Order matters: the most specific signals come first.
 * Alien, refugee and military cards are matched by the words in their own titles; the
 * layouts themselves have not been verified against samples, so treat those three as
 * informational and do not drive flow decisions from them.
 */
export function classifyKenyanDocument(rawText: string | null | undefined): KenyaDocumentVariant | null {
  if (!rawText) return null;
  const compact = rawText.toUpperCase().replace(/\s+/g, '');
  if (/(?:^|[^A-Z<])P[A-Z<]KEN[A-Z<]/.test(compact) || /P<KEN/.test(compact)) return 'passport';

  if (!isLikelyKenyanDocument(rawText)) return null;
  if (/\bREFUGEE\b/i.test(rawText)) return 'refugee_id';
  if (/\bALIEN\b|FOREIGN\s+NATIONAL/i.test(rawText)) return 'alien_id';
  if (/DRIVING\s+LICEN[CS]E/i.test(rawText)) return 'driving_licence';
  if (/KENYA\s+DEFEN[CS]E\s+FORCES|\bMILITARY\b|\bKDF\b/i.test(rawText)) return 'military_id';
  if (/\bPASSPORT\b/i.test(rawText)) return 'passport';
  if (/\bMAISHA\b/i.test(rawText)) return 'maisha_card';
  if (KE_NATIONAL_ID_FIELDS.test(rawText)) return 'legacy_id';
  return null;
}

// ── MRZ rules ───────────────────────────────────────────────────────────────

export type KenyaMrzVerdict = 'PASS' | 'REVIEW' | 'REJECT';

export interface KenyaMrzCheck {
  code: string;
  /** What a failure of this check means for the verification. */
  severity: 'reject' | 'review';
  passed: boolean;
  /** Field names and codes only, never values. */
  detail: string;
}

export interface KenyaMrzReport {
  format: string;
  document_code: string;
  verdict: KenyaMrzVerdict;
  checks: KenyaMrzCheck[];
  /** Codes of the checks that failed, for compact logging. */
  failed_codes: string[];
}

/** Printed (visual-zone) values read by the OCR before the MRZ filled any gaps. */
export interface PrintedFields {
  name?: string | null;
  document_number?: string | null;
  date_of_birth?: string | null;
  expiration_date?: string | null;
}

const MS_PER_YEAR = 365.25 * 24 * 3600 * 1000;
const MAX_AGE_YEARS = 120;

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 1 : 1 - levenshtein(a, b) / max;
}

const alnum = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
/** Name as an order-independent, accent- and punctuation-free token string. */
const nameKey = (s: string) =>
  s.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z\s]/g, ' ')
    .split(/\s+/).filter(Boolean).sort().join('');

function validIso(iso: string | null | undefined): Date | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : d;
}

/**
 * Evaluate a read MRZ against ICAO 9303 and Kenya-specific rules, and cross-check the
 * printed fields against it. `now` is injectable for tests.
 */
export function evaluateKenyanMrz(
  reading: MrzReading,
  printed: PrintedFields = {},
  now: Date = new Date(),
): KenyaMrzReport {
  const checks: KenyaMrzCheck[] = [];
  const add = (code: string, severity: 'reject' | 'review', passed: boolean, detail: string) =>
    checks.push({ code, severity, passed, detail });

  const f = reading.fields;
  const documentCode = (reading.lines[0] ?? '').charAt(0).toUpperCase();

  // 1. ICAO check digits
  const failedFields = (Object.keys(f) as (keyof typeof f)[]).filter(k => f[k].check === 'failed');
  add(
    'MRZ_CHECK_DIGITS',
    'reject',
    reading.valid && failedFields.length === 0,
    failedFields.length ? `check digit failed: ${failedFields.join(', ')}` : reading.valid ? 'all check digits valid' : 'composite check digit invalid',
  );

  // 2. Issuing state must be Kenya
  const issuer = f.issuing_country.value;
  add('MRZ_ISSUING_STATE', issuer ? 'reject' : 'review', issuer === 'KEN',
    issuer ? (issuer === 'KEN' ? 'issued by KEN' : 'issuing state is not KEN') : 'issuing state unreadable');

  // 3. A Kenyan passport belongs to a Kenyan citizen
  if (documentCode === 'P' && issuer === 'KEN' && f.nationality.value) {
    add('MRZ_PASSPORT_NATIONALITY', 'review', f.nationality.value === 'KEN', 'passport nationality compared with KEN');
  }

  // 4. Dates
  const dob = validIso(f.date_of_birth.value);
  const exp = validIso(f.expiry_date.value);
  const ageYears = dob ? (now.getTime() - dob.getTime()) / MS_PER_YEAR : NaN;
  add('MRZ_DOB_VALID', 'reject', !!dob && dob <= now && ageYears <= MAX_AGE_YEARS,
    !dob ? 'date of birth unreadable or not a real date' : dob > now ? 'date of birth in the future' : ageYears > MAX_AGE_YEARS ? 'implausible age' : 'date of birth plausible');
  add('MRZ_EXPIRY_VALID', 'reject', !!exp && (!dob || exp > dob),
    !exp ? 'expiry unreadable or not a real date' : dob && exp <= dob ? 'expiry is not after date of birth' : 'expiry plausible');
  if (exp) add('DOCUMENT_EXPIRED', 'reject', exp >= new Date(now.toISOString().slice(0, 10) + 'T00:00:00Z'), 'expiry compared with today');

  // 5. Sex
  if (f.sex.value) add('MRZ_SEX', 'review', ['M', 'F', 'X', '<'].includes(f.sex.value), 'sex marker');

  // 6. Printed zone vs MRZ. Only compared when both sides were actually read.
  if (printed.document_number && f.document_number.value && f.document_number.check !== 'failed') {
    const p = alnum(printed.document_number), m = alnum(f.document_number.value);
    const s = similarity(p, m);
    // One OCR slip is review; anything further apart is a different number.
    add('PRINTED_MRZ_NUMBER', s >= 0.8 ? 'review' : 'reject', p === m, 'document number, printed vs MRZ');
  }
  if (dob && printed.date_of_birth && validIso(printed.date_of_birth)) {
    add('PRINTED_MRZ_DOB', 'reject', printed.date_of_birth === f.date_of_birth.value, 'date of birth, printed vs MRZ');
  }
  if (exp && printed.expiration_date && validIso(printed.expiration_date)) {
    add('PRINTED_MRZ_EXPIRY', 'review', printed.expiration_date === f.expiry_date.value, 'expiry date, printed vs MRZ');
  }
  const mrzName = [f.first_names.value, f.last_name.value].filter(Boolean).join(' ');
  if (printed.name && mrzName) {
    const s = similarity(nameKey(printed.name), nameKey(mrzName));
    add('PRINTED_MRZ_NAME', s >= 0.5 ? 'review' : 'reject', s >= 0.8, 'name, printed vs MRZ');
  }

  const failed = checks.filter(c => !c.passed);
  const verdict: KenyaMrzVerdict = failed.some(c => c.severity === 'reject')
    ? 'REJECT'
    : failed.length ? 'REVIEW' : 'PASS';

  return {
    format: reading.format,
    document_code: documentCode,
    verdict,
    checks,
    failed_codes: failed.map(c => c.code),
  };
}

/**
 * Raw OCR text to report. Returns null when the document is not Kenyan or carries no
 * readable MRZ, so callers can leave the result untouched. `knownCountry` is the
 * caller-supplied issuing country if there was one.
 */
export function buildKenyanMrzReport(
  rawText: string | null | undefined,
  printed: PrintedFields,
  knownCountry?: string | null,
  now: Date = new Date(),
): KenyaMrzReport | null {
  if (!rawText) return null;
  const looksKenyan = knownCountry?.toUpperCase() === 'KE'
    || classifyKenyanDocument(rawText) !== null;
  if (!looksKenyan) return null;
  const reading = readMrzFromText(rawText);
  if (!reading) return null;
  return evaluateKenyanMrz(reading, printed, now);
}
