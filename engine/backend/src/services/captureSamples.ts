/**
 * Rules for consented data capture (volunteer samples for model evaluation and training).
 * Pure functions: no I/O, so the rules are testable and the routes stay thin.
 */

export const CONSENT_VERSION = '2026-12-v1';

/** Shown to the volunteer before anything can be uploaded; the version is stored with each sample. */
export const CONSENT_TEXT = [
  'You are contributing photos to improve identity-verification software.',
  'We will store the images you upload (of an ID card, your face, or a deliberate fake such as a printed photo or a screen) together with the label you choose.',
  'They are used only to test and train fraud-detection models for this service, are not shared outside the project, and are kept until you delete them or the collection ends.',
  'Only upload your own ID or one whose holder has agreed to this. You can delete anything you uploaded from this page at any time.',
];

export const ITEM_KINDS = ['id_front', 'id_back', 'selfie'] as const;
export const LABELS = ['bona_fide', 'print', 'screen_replay', 'photocopy', 'mask', 'other'] as const;
export const CARD_TYPES = ['maisha', 'gen2', 'other'] as const;
export type ItemKind = typeof ITEM_KINDS[number];
export type SampleLabel = typeof LABELS[number];
export type CardType = typeof CARD_TYPES[number];

/** The most a single volunteer can add to one collection: bounds abuse of a public link. */
export const MAX_SAMPLES_PER_CONTRIBUTOR = 200;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

/** What "enough" means for training a spoof detector; mirrors devtools/dataset/report.sh. */
export const READINESS = { per_class: 200, people: 30 } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** JPEG or PNG by content, not by the name or type the client claims. */
export function sniffImage(buf: Buffer): 'image/jpeg' | 'image/png' | null {
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  return null;
}

export interface SampleInput {
  contributor_id: string;
  item_kind: ItemKind;
  label: SampleLabel;
  card_type: CardType | null;
}

/** Validates the fields of an upload. Consent must be explicit and for the current wording. */
export function validateSampleInput(body: Record<string, unknown>): { ok: true; value: SampleInput } | { ok: false; error: string } {
  if (String(body.consent) !== 'true' || body.consent_version !== CONSENT_VERSION) {
    return { ok: false, error: 'Consent to the current terms is required before uploading.' };
  }
  if (!isUuid(body.contributor_id)) return { ok: false, error: 'Missing contributor id.' };
  const item_kind = body.item_kind as ItemKind;
  const label = body.label as SampleLabel;
  if (!ITEM_KINDS.includes(item_kind)) return { ok: false, error: 'Choose what you are photographing.' };
  if (!LABELS.includes(label)) return { ok: false, error: 'Choose whether this is genuine or what kind of fake.' };
  // Some attacks only make sense for one kind of subject.
  if (label === 'photocopy' && item_kind === 'selfie') return { ok: false, error: 'A photocopy attack applies to an ID card, not a face.' };
  if (label === 'mask' && item_kind !== 'selfie') return { ok: false, error: 'A mask attack applies to a face, not an ID card.' };
  let card_type: CardType | null = null;
  if (item_kind !== 'selfie') {
    const ct = (body.card_type ?? 'other') as CardType;
    if (!CARD_TYPES.includes(ct)) return { ok: false, error: 'Choose the card type.' };
    card_type = ct;
  }
  return { ok: true, value: { contributor_id: body.contributor_id as string, item_kind, label, card_type } };
}

export interface SampleRow { label: string; contributor_id: string; item_kind: string }

/** Counts per label and kind, distinct people, and whether the set is big enough to train on. */
export function summarize(rows: SampleRow[]) {
  const by_label: Record<string, number> = {};
  const by_kind: Record<string, number> = {};
  const people = new Set<string>();
  for (const r of rows) {
    by_label[r.label] = (by_label[r.label] ?? 0) + 1;
    by_kind[r.item_kind] = (by_kind[r.item_kind] ?? 0) + 1;
    people.add(r.contributor_id);
  }
  const bona_fide = by_label.bona_fide ?? 0;
  const attacks = rows.length - bona_fide;
  const ready = bona_fide >= READINESS.per_class && attacks >= READINESS.per_class && people.size >= READINESS.people;
  return {
    total: rows.length, by_label, by_kind, people: people.size, bona_fide, attacks, ready,
    needs: {
      bona_fide: Math.max(0, READINESS.per_class - bona_fide),
      attacks: Math.max(0, READINESS.per_class - attacks),
      people: Math.max(0, READINESS.people - people.size),
    },
  };
}
