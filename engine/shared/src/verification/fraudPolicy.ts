/**
 * Fraud-control policy: how each protection signal turns into a decision.
 *
 * Every control reads a RISK between 0 (looks genuine) and 1 (looks fake). The policy sets two
 * cut-offs per control: at or above `review_at` a person must look at the case; at or above
 * `reject_at` it is refused outright. `null` means "never take that action". Everything here is
 * a pure function of numbers: the same signals and policy always give the same findings, so
 * decisions stay auditable. No model decides anything; models only produce the risk numbers.
 */

export const FRAUD_CONTROL_IDS = [
  'document_tampering',
  'ai_generated_document',
  'document_layout',
  'photocopy_or_screen',
  'image_substitution',
  'deepfake',
] as const;
export type FraudControlId = (typeof FRAUD_CONTROL_IDS)[number];

export type FraudAction = 'pass' | 'review' | 'reject';

export interface FraudControlSetting {
  enabled: boolean;
  /** Risk at or above which a person must review the case. null = never. */
  review_at: number | null;
  /** Risk at or above which the verification is refused. null = never. */
  reject_at: number | null;
}

export interface FaceMatchSetting {
  /** Similarity below this is refused. */
  reject_below: number;
  /** Similarity at or above this is approved without a person. null = always send to a reviewer. */
  auto_approve_at: number | null;
}

export type FraudPresetName = 'lenient' | 'recommended' | 'strict';

export interface FraudPolicy {
  version: 1;
  preset: FraudPresetName | 'custom';
  controls: Record<FraudControlId, FraudControlSetting>;
  face_match: FaceMatchSetting;
}

export interface FraudControlInfo {
  id: FraudControlId;
  title: string;
  description: string;
  /** Where in the flow it applies. */
  applies_to: 'front_id' | 'live_capture';
}

export const FRAUD_CONTROL_INFO: FraudControlInfo[] = [
  { id: 'document_tampering', applies_to: 'front_id', title: 'ID card tampering',
    description: 'Edited or retouched areas: error-level analysis, double compression, colour and texture anomalies.' },
  { id: 'ai_generated_document', applies_to: 'front_id', title: 'AI-generated document',
    description: 'Frequency-domain traces typical of images made by generative models.' },
  { id: 'document_layout', applies_to: 'front_id', title: 'Card layout',
    description: 'The portrait sits where this card type puts it, at the expected size and position.' },
  { id: 'photocopy_or_screen', applies_to: 'front_id', title: 'Photocopy or screen replay',
    description: 'A copy of a card, or a photo of a phone or monitor showing one: moire, missing colour, flat tones, screen glare.' },
  { id: 'image_substitution', applies_to: 'front_id', title: 'Portrait substitution',
    description: 'A portrait pasted onto a genuine card: the photo area is processed differently from the rest of the card.' },
  { id: 'deepfake', applies_to: 'live_capture', title: 'Deepfake or synthetic face',
    description: 'The live photo looks generated or face-swapped. Needs the deepfake model to be installed.' },
];

const s = (review_at: number | null, reject_at: number | null, enabled = true): FraudControlSetting =>
  ({ enabled, review_at, reject_at });

/**
 * Recommended starting values. They are conservative guesses from the detectors' own
 * behaviour, not measurements on Kenyan traffic: tune them against the cases the Test
 * console and Data capture produce before relying on them to refuse customers.
 */
export const FRAUD_PRESETS: Record<FraudPresetName, FraudPolicy> = {
  lenient: {
    version: 1, preset: 'lenient',
    controls: {
      document_tampering: s(0.55, null), ai_generated_document: s(0.60, null), document_layout: s(0.50, null),
      photocopy_or_screen: s(0.60, null), image_substitution: s(0.60, null), deepfake: s(0.70, null),
    },
    face_match: { reject_below: 0.55, auto_approve_at: null },
  },
  recommended: {
    version: 1, preset: 'recommended',
    controls: {
      document_tampering: s(0.45, 0.75), ai_generated_document: s(0.50, null), document_layout: s(0.40, null),
      photocopy_or_screen: s(0.45, 0.80), image_substitution: s(0.45, null), deepfake: s(0.60, 0.90),
    },
    face_match: { reject_below: 0.60, auto_approve_at: null },
  },
  strict: {
    version: 1, preset: 'strict',
    controls: {
      document_tampering: s(0.36, 0.60), ai_generated_document: s(0.40, 0.80), document_layout: s(0.30, 0.65),
      photocopy_or_screen: s(0.30, 0.65), image_substitution: s(0.35, 0.80), deepfake: s(0.45, 0.75),
    },
    face_match: { reject_below: 0.70, auto_approve_at: null },
  },
};

// Why tampering sits at 0.45 and not lower: every genuine phone photo of a card measured so far
// reads 0.67 (risk 0.33) because two heuristics (no EXIF, a spectral flag) always fire, so a
// lower review cut-off would send every customer to a person.
export const DEFAULT_FRAUD_POLICY: FraudPolicy = FRAUD_PRESETS.recommended;

const clamp01 = (n: unknown): number | null => {
  if (n === null || n === undefined || n === '') return null;
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
};

/**
 * Turn stored or submitted JSON into a safe policy. Unknown controls are dropped, missing ones
 * take the recommended value, numbers are clamped to 0..1, and a reject cut-off below the review
 * cut-off is raised to it (a case cannot be refused before it would be reviewed).
 */
export function normalizeFraudPolicy(input: unknown): FraudPolicy {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, any>;
  const base = DEFAULT_FRAUD_POLICY;
  const controls = {} as Record<FraudControlId, FraudControlSetting>;
  for (const id of FRAUD_CONTROL_IDS) {
    const given = raw.controls?.[id] ?? {};
    const def = base.controls[id];
    let review_at = 'review_at' in given ? clamp01(given.review_at) : def.review_at;
    let reject_at = 'reject_at' in given ? clamp01(given.reject_at) : def.reject_at;
    if (review_at !== null && reject_at !== null && reject_at < review_at) reject_at = review_at;
    controls[id] = { enabled: typeof given.enabled === 'boolean' ? given.enabled : def.enabled, review_at, reject_at };
  }
  const fm = raw.face_match ?? {};
  const reject_below = clamp01(fm.reject_below) ?? base.face_match.reject_below;
  let auto = 'auto_approve_at' in fm ? clamp01(fm.auto_approve_at) : base.face_match.auto_approve_at;
  if (auto !== null && auto < reject_below) auto = reject_below;
  const policy: FraudPolicy = { version: 1, preset: 'custom', controls, face_match: { reject_below, auto_approve_at: auto } };
  // The label is derived from the numbers, never trusted: it names a preset only while they match it.
  const sig = (x: FraudPolicy) => JSON.stringify({ c: x.controls, f: x.face_match });
  for (const name of ['lenient', 'recommended', 'strict'] as const) {
    if (sig(policy) === sig(FRAUD_PRESETS[name])) { policy.preset = name; break; }
  }
  return policy;
}

/** One measured signal: a risk number plus what produced it. */
export interface FraudSignal {
  control: FraudControlId;
  risk: number;
  detail: string;
}

export interface FraudFinding extends FraudSignal {
  action: FraudAction;
  review_at: number | null;
  reject_at: number | null;
}

export function evaluateFraudSignals(signals: FraudSignal[], policy: FraudPolicy): FraudFinding[] {
  const findings: FraudFinding[] = [];
  for (const sig of signals) {
    const c = policy.controls[sig.control];
    if (!c || !c.enabled || !Number.isFinite(sig.risk)) continue;
    const risk = Math.min(1, Math.max(0, sig.risk));
    const action: FraudAction =
      c.reject_at !== null && risk >= c.reject_at ? 'reject'
      : c.review_at !== null && risk >= c.review_at ? 'review'
      : 'pass';
    findings.push({ ...sig, risk, action, review_at: c.review_at, reject_at: c.reject_at });
  }
  return findings;
}

/** The most severe action across findings. */
export function worstAction(findings: FraudFinding[]): FraudAction {
  if (findings.some(f => f.action === 'reject')) return 'reject';
  if (findings.some(f => f.action === 'review')) return 'review';
  return 'pass';
}

const REJECT_MESSAGES: Record<FraudControlId, { reason: string; user: string }> = {
  document_tampering: { reason: 'DOCUMENT_TAMPERED', user: 'We could not accept this ID because it looks edited. Please use your original card.' },
  ai_generated_document: { reason: 'DOCUMENT_SYNTHETIC', user: 'We could not accept this ID image. Please photograph your original card.' },
  document_layout: { reason: 'DOCUMENT_LAYOUT_INVALID', user: 'This does not look like the expected ID layout. Please photograph the whole card.' },
  photocopy_or_screen: { reason: 'DOCUMENT_COPY_DETECTED', user: 'This looks like a copy or a photo of a screen. Please photograph your original card in person.' },
  image_substitution: { reason: 'PORTRAIT_SUBSTITUTED', user: 'We could not accept this ID because the photo area looks altered.' },
  deepfake: { reason: 'DEEPFAKE_DETECTED', user: 'We could not verify that this is a live person. Please try again with your own camera.' },
};

export function rejectionFor(finding: FraudFinding): { reason: string; detail: string; user: string } {
  const m = REJECT_MESSAGES[finding.control];
  return {
    reason: m.reason,
    user: m.user,
    detail: `${finding.control} risk ${finding.risk.toFixed(2)} at or above reject cut-off ${finding.reject_at?.toFixed(2)} (${finding.detail})`,
  };
}

/** Where the Face-match setting lands a similarity score. */
export function evaluateFaceMatchPolicy(similarity: number, s: FaceMatchSetting): 'reject' | 'review' | 'approve' {
  if (similarity < s.reject_below) return 'reject';
  if (s.auto_approve_at !== null && similarity >= s.auto_approve_at) return 'approve';
  return 'review';
}

/** Risk signals for a front-ID extraction. Signals a detector did not produce are omitted. */
export function frontIdSignals(front: {
  authenticity?: { score?: number; ganScore?: number; zoneScore?: number; flags?: string[];
    recapture?: { risk: number; reasons?: string[] }; substitution?: { risk: number; reasons?: string[] } } | null;
}): FraudSignal[] {
  const a = front.authenticity;
  if (!a) return [];
  const out: FraudSignal[] = [];
  const flags = (a.flags ?? []).join(', ') || 'no flags';
  if (typeof a.score === 'number') out.push({ control: 'document_tampering', risk: 1 - a.score, detail: `authenticity ${a.score.toFixed(2)}; ${flags}` });
  if (typeof a.ganScore === 'number') out.push({ control: 'ai_generated_document', risk: 1 - a.ganScore, detail: `frequency score ${a.ganScore.toFixed(2)}` });
  if (typeof a.zoneScore === 'number') out.push({ control: 'document_layout', risk: 1 - a.zoneScore, detail: `layout score ${a.zoneScore.toFixed(2)}` });
  if (a.recapture) out.push({ control: 'photocopy_or_screen', risk: a.recapture.risk, detail: (a.recapture.reasons ?? []).join('; ') || 'recapture checks' });
  if (a.substitution) out.push({ control: 'image_substitution', risk: a.substitution.risk, detail: (a.substitution.reasons ?? []).join('; ') || 'portrait checks' });
  return out;
}

/** Risk signal for a live capture. A detector that reports an even 50/50 is not installed. */
export function liveCaptureSignals(live: {
  deepfake_check?: { realProbability: number; fakeProbability: number } | null;
}): FraudSignal[] {
  const d = live.deepfake_check;
  if (!d) return [];
  if (d.realProbability === 0.5 && d.fakeProbability === 0.5) return [];
  return [{ control: 'deepfake', risk: d.fakeProbability, detail: `fake probability ${d.fakeProbability.toFixed(2)}` }];
}
