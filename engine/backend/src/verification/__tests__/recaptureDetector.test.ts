import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { analyzeRecapture, analyzeSubstitution, ramp } from '@idswyft/shared';

// A synthetic coloured "card": a deterministic noisy texture in blues and yellows.
async function card(w = 900, h = 600): Promise<Buffer> {
  const data = Buffer.alloc(w * h * 3);
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3, n = rnd() * 30;
    data[i] = 70 + n + (x / w) * 40; data[i + 1] = 110 + n; data[i + 2] = 170 + n - (y / h) * 30;
  }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } }).blur(0.8).jpeg({ quality: 90 }).toBuffer();
}

describe('recapture detector', () => {
  it('ramp maps and clamps', () => {
    expect(ramp(5, 0, 10)).toBe(0.5);
    expect(ramp(-1, 0, 10)).toBe(0);
    expect(ramp(99, 0, 10)).toBe(1);
  });

  it('a coloured card photo is low risk', async () => {
    const r = await analyzeRecapture(await card());
    expect(r.risk).toBeLessThan(0.2);
  });

  it('is deterministic', async () => {
    const b = await card();
    expect((await analyzeRecapture(b)).risk).toBe((await analyzeRecapture(b)).risk);
  });

  it('a black-and-white, high-contrast copy is high risk', async () => {
    const copy = await sharp(await card()).greyscale().linear(2.2, -120).jpeg({ quality: 80 }).toBuffer();
    const r = await analyzeRecapture(copy);
    expect(r.risk).toBeGreaterThan(0.8);
    expect(r.reasons.join(' ')).toContain('colour');
  });

  it('a pixel-grid overlay (screen) is high risk', async () => {
    const grid = Buffer.from(`<svg width="900" height="600" xmlns="http://www.w3.org/2000/svg"><defs><pattern id="p" width="3" height="3" patternUnits="userSpaceOnUse"><rect width="1" height="3" fill="black" opacity="0.35"/></pattern></defs><rect width="100%" height="100%" fill="url(#p)"/></svg>`);
    const screen = await sharp(await card()).composite([{ input: grid }]).jpeg({ quality: 85 }).toBuffer();
    const r = await analyzeRecapture(screen);
    expect(r.risk).toBeGreaterThan(0.8);
    expect(r.reasons.join(' ')).toContain('periodic');
  });

  it('a mostly-white capture is NOT treated as a copy (a genuine card on a white surface clips pixels)', async () => {
    const base = await card();
    const white = await sharp(base).composite([{ input: { create: { width: 900, height: 250, channels: 3, background: '#ffffff' } }, top: 0, left: 0 }]).jpeg().toBuffer();
    expect((await analyzeRecapture(white)).risk).toBeLessThan(0.5);
  });

  it('substitution check returns null for a tiny face box', async () => {
    expect(await analyzeSubstitution(await card(), { x: 10, y: 10, width: 10, height: 10 })).toBeNull();
  });
});
