/**
 * Photocopy / screen-replay / portrait-substitution measurements for a photographed ID card.
 *
 * Deterministic image statistics only: the same image always gives the same numbers. Each
 * check turns a measurement into a 0..1 risk by a fixed linear ramp between a "genuine ceiling"
 * and an "attack floor". Those ramp ends are calibrated on a handful of genuine phone photos
 * plus synthetic attacks; they are starting points, not measurements on real fraud traffic.
 */
import sharp from 'sharp';

export interface RiskReport { risk: number; reasons: string[]; metrics: Record<string, number> }

export interface FaceBox { x: number; y: number; width: number; height: number }

const SIZE = 256;

/** Map v from [lo, hi] to 0..1 (clamped). lo = genuine ceiling, hi = attack floor. */
export const ramp = (v: number, lo: number, hi: number): number => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

async function lumaAndChroma(buf: Buffer, size = SIZE) {
  const { data } = await sharp(buf).rotate().removeAlpha().resize(size, size, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const luma = new Float64Array(size * size);
  let chroma = 0, clipped = 0;
  for (let i = 0; i < size * size; i++) {
    const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = y;
    chroma += Math.max(r, g, b) - Math.min(r, g, b);
    if (y <= 6 || y >= 249) clipped++;
  }
  return { luma, chroma: chroma / (size * size) / 255, clipped: clipped / (size * size) };
}

/**
 * Centre crop at the photo's own resolution (a power-of-two square, up to 512). A screen's pixel
 * grid is a fine pattern that shrinking the whole photo would erase.
 */
async function nativeLumaCrop(buf: Buffer): Promise<{ luma: Float64Array; size: number }> {
  const meta = await sharp(buf).rotate().metadata();
  const W = meta.width ?? 0, H = meta.height ?? 0;
  const lim = Math.min(512, W, H);
  const size = lim >= 512 ? 512 : lim >= 256 ? 256 : 128;
  const { data } = await sharp(buf).rotate()
    .extract({ left: Math.max(0, Math.floor((W - size) / 2)), top: Math.max(0, Math.floor((H - size) / 2)), width: size, height: size })
    .greyscale().raw().toBuffer({ resolveWithObject: true });
  const luma = new Float64Array(size * size);
  for (let i = 0; i < luma.length; i++) luma[i] = data[i];
  return { luma, size };
}

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/**
 * Strongest narrow periodic peak in the upper half of the row-averaged spectrum, relative to
 * its neighbours. A screen's pixel grid (and the moire it makes against the camera sensor)
 * shows up as narrow peaks; ordinary printed texture is broadband.
 */
export function spectralPeakProminence(luma: Float64Array, size = SIZE): number {
  const power = new Float64Array(size / 2);
  for (let y = 0; y < size; y += 2) {
    const re = new Float64Array(size), im = new Float64Array(size);
    let mean = 0;
    for (let x = 0; x < size; x++) mean += luma[y * size + x];
    mean /= size;
    for (let x = 0; x < size; x++) re[x] = (luma[y * size + x] - mean) * (0.5 - 0.5 * Math.cos((2 * Math.PI * x) / (size - 1)));
    fft(re, im);
    for (let k = 0; k < size / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
  }
  let best = 0;
  for (let k = Math.floor(size / 8); k < size / 2 - 6; k++) {
    let around = 0, n = 0;
    for (let d = -6; d <= 6; d++) { if (Math.abs(d) < 2) continue; around += power[k + d]; n++; }
    const ratio = power[k] / (around / n + 1e-9);
    if (ratio > best) best = ratio;
  }
  return best;
}

export interface RecaptureOptions { /** override ramp ends, for tests */ ramps?: Partial<Record<'chroma' | 'clipped' | 'peak', [number, number]>> }

/** Risk that the image is a photocopy or a photo of a screen rather than the physical card. */
export async function analyzeRecapture(buf: Buffer, opts: RecaptureOptions = {}): Promise<RiskReport> {
  const { chroma, clipped } = await lumaAndChroma(buf);
  const { luma, size } = await nativeLumaCrop(buf);
  const peak = spectralPeakProminence(luma, size);
  const r = { chroma: [0.07, 0.02] as [number, number], clipped: [0.06, 0.30] as [number, number], peak: [25, 90] as [number, number], ...opts.ramps };
  // chroma runs the other way: LOW colour is the attack (a black-and-white copy)
  const noColour = ramp(r.chroma[0] - chroma, 0, r.chroma[0] - r.chroma[1]);
  // Pure black/white share is reported but never drives the risk: a genuine photo of a card on a
  // white surface clips a third of its pixels (seen on a real capture), so it is not evidence.
  const flatTones = ramp(clipped, r.clipped[0], r.clipped[1]);
  const periodic = ramp(peak, r.peak[0], r.peak[1]);
  const reasons: string[] = [];
  if (noColour >= 0.5) reasons.push(`almost no colour (${chroma.toFixed(3)}), like a black-and-white copy`);
  if (periodic >= 0.5) reasons.push(`strong periodic pattern (${peak.toFixed(0)}x), like a screen grid or moire`);
  return { risk: Math.max(noColour, periodic), reasons, metrics: { chroma, clipped, peak } };
}

/** Sharpness (std of high-pass residual) inside a region. */
async function regionNoise(buf: Buffer, box: { left: number; top: number; width: number; height: number }): Promise<number> {
  const region = sharp(buf).rotate().extract(box).greyscale();
  const base = await region.clone().resize({ width: 96, withoutEnlargement: false }).raw().toBuffer({ resolveWithObject: true });
  const blur = await region.clone().resize({ width: 96 }).blur(1.2).raw().toBuffer();
  let s = 0, s2 = 0;
  for (let i = 0; i < base.data.length; i++) { const d = base.data[i] - blur[i]; s += d; s2 += d * d; }
  const n = base.data.length, m = s / n;
  return Math.sqrt(Math.max(0, s2 / n - m * m));
}

/**
 * Was the portrait processed like the rest of the card? A photo pasted onto a card tends to
 * carry different sharpness/grain than the printed card around it. Compares the high-frequency
 * detail inside the portrait box with the card area beside and below it.
 */
export async function analyzeSubstitution(buf: Buffer, face: FaceBox, opts: { ramp?: [number, number] } = {}): Promise<RiskReport | null> {
  const meta = await sharp(buf).rotate().metadata();
  const W = meta.width ?? 0, H = meta.height ?? 0;
  if (!W || !H || face.width < 24 || face.height < 24) return null;
  const clampBox = (l: number, t: number, w: number, h: number) => {
    const left = Math.max(0, Math.round(l)), top = Math.max(0, Math.round(t));
    return { left, top, width: Math.max(8, Math.min(W - left, Math.round(w))), height: Math.max(8, Math.min(H - top, Math.round(h))) };
  };
  const portrait = clampBox(face.x - face.width * 0.15, face.y - face.height * 0.2, face.width * 1.3, face.height * 1.4);
  // The text block beside the portrait: same card, same print, no face.
  const side = face.x + face.width / 2 < W / 2
    ? clampBox(portrait.left + portrait.width + face.width * 0.2, portrait.top, face.width * 1.6, portrait.height)
    : clampBox(portrait.left - face.width * 1.8, portrait.top, face.width * 1.6, portrait.height);
  if (side.width < 24) return null;
  const [inside, beside] = await Promise.all([regionNoise(buf, portrait), regionNoise(buf, side)]);
  const ratio = (inside + 1e-6) / (beside + 1e-6);
  const dev = Math.abs(Math.log(ratio));
  const [lo, hi] = opts.ramp ?? [1.8, 3.0];
  const risk = ramp(dev, lo, hi);
  return {
    risk,
    reasons: risk >= 0.5 ? [`portrait detail differs from the card around it by ${ratio.toFixed(2)}x`] : [],
    metrics: { inside, beside, ratio, dev },
  };
}
