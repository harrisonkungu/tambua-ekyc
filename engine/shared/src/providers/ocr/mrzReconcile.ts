/**
 * Reconcile what the front prints with what the back's machine-readable zone says.
 *
 * Camera OCR on the printed side is the weaker reading: the MRZ carries check digits, so a field
 * the zone has confirmed is the better value. For each of ID number, serial number, date of
 * birth and (Maisha) expiry date:
 *   match                    both agree
 *   corrected_from_mrz       they differ by one or two characters and the MRZ value is
 *                            check-digit verified: the front was most likely misread, the MRZ
 *                            value is the resolved one
 *   mismatch                 they differ by more: nothing is corrected, a person looks at it
 *   mrz_unavailable          the zone could not give a verified value
 *   front_unavailable        the front gave nothing: the MRZ value is the resolved one
 * Correcting a near-miss does NOT make the check pass: a doctored printed digit looks exactly
 * like a misread one, so the callers keep such cases at review. Pure and deterministic.
 */

export type ReconcileAction = 'match' | 'corrected_from_mrz' | 'mismatch' | 'mrz_unavailable' | 'front_unavailable' | 'both_unavailable';

export interface ReconcileEntry {
  field: 'id_number' | 'serial_number' | 'date_of_birth' | 'expiry_date';
  action: ReconcileAction;
  /** The value to use going forward (MRZ value when it is verified and the front is missing or a near-miss). */
  resolved: string;
  /** Edit distance front→MRZ when both exist. */
  distance: number | null;
}

const FIELDS: ReconcileEntry['field'][] = ['id_number', 'serial_number', 'date_of_birth', 'expiry_date'];

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** Dates are compared as digits so 12.03.1990 and 1990-03-12 are the same value. */
const norm = (field: string, v: unknown): string => {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (field === 'date_of_birth' || field === 'expiry_date') {
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (iso) return iso[1] + iso[2] + iso[3];
    const dmy = s.match(/^(\d{1,2})[.\-\/ ](\d{1,2})[.\-\/ ](\d{4})$/);
    if (dmy) return dmy[3] + dmy[2].padStart(2, '0') + dmy[1].padStart(2, '0');
  }
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
};

/**
 * @param front   the front's OCR fields
 * @param back    the back payload (the MRZ values here are already withheld when their check digit failed)
 * @param unchecked fields whose MRZ value has no check digit (older card ID number): never used to correct
 */
export function reconcileWithMrz(
  front: Record<string, unknown>,
  back: Record<string, unknown>,
  unchecked: string[] = [],
): ReconcileEntry[] {
  const out: ReconcileEntry[] = [];
  const legacy = back.document_variant === 'KE_GEN2' || front.document_variant === 'KE_GEN2';
  for (const field of FIELDS) {
    if (legacy && field === 'expiry_date') continue;        // the older card has none
    if (!legacy && field === 'serial_number') continue;      // only the older card prints it in the zone
    const f = norm(field, front[field]), m = norm(field, back[field]);
    const trustedMrz = !!m && !unchecked.includes(field);
    if (!f && !m) { out.push({ field, action: 'both_unavailable', resolved: '', distance: null }); continue; }
    if (!m) { out.push({ field, action: 'mrz_unavailable', resolved: String(front[field] ?? ''), distance: null }); continue; }
    if (!f) { out.push({ field, action: 'front_unavailable', resolved: String(back[field]), distance: null }); continue; }
    const d = f === m ? 0 : distance(f, m);
    if (d === 0) out.push({ field, action: 'match', resolved: String(back[field]), distance: 0 });
    else if (d <= 2 && trustedMrz) out.push({ field, action: 'corrected_from_mrz', resolved: String(back[field]), distance: d });
    else out.push({ field, action: 'mismatch', resolved: String(front[field] ?? ''), distance: d });
  }
  return out;
}
