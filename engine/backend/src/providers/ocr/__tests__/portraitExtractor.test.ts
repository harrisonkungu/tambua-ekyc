import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { extractPortrait, closeChannel, portraitBoxFromFace, suppressSecurityLines } from '@idswyft/shared';

/** Flat grey "face" block with thin dark vertical lines drawn across it (invented, no real data). */
async function linedImage(w = 200, h = 200) {
  const px = Buffer.alloc(w * h * 3, 170);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inBlock = x > 50 && x < 150 && y > 50 && y < 150;
    const v = inBlock ? 60 : 170;
    const line = x % 7 === 0;               // 1 px dark line every 7 px
    for (let c = 0; c < 3; c++) px[(y * w + x) * 3 + c] = line ? 20 : v;
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}
const lum = async (buf: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return data[(y * info.width + x) * 3];
};

describe('portrait extractor', () => {
  it('closing fills a 1 px dark line but keeps a wide dark area', () => {
    const w = 21, h = 9, p = new Uint8Array(w * h).fill(200);
    for (let y = 0; y < h; y++) { p[y * w + 3] = 10; for (let x = 12; x < 20; x++) p[y * w + x] = 10; }
    const c = closeChannel(p, w, h, 2);
    expect(c[4 * w + 3]).toBe(200);          // line gone
    expect(c[4 * w + 15]).toBe(10);          // wide block kept
  });

  it('removes lines inside the face block and leaves the block dark', async () => {
    const img = await linedImage();
    const cleaned = await suppressSecurityLines(img, 2);
    expect(await lum(img, 70, 100)).toBeLessThan(40);              // a line pixel in the original (x=70 is 10*7)
    expect(await lum(cleaned, 70, 100)).toBeGreaterThan(45);       // filled to about the block's level
    expect(await lum(cleaned, 100, 100)).toBeLessThan(90);         // block itself still dark
  });

  it('crops around a face box and is deterministic', async () => {
    const img = await linedImage(400, 300);
    const a = await extractPortrait(img, { faceBox: { x: 150, y: 100, width: 60, height: 70 } });
    const b = await extractPortrait(img, { faceBox: { x: 150, y: 100, width: 60, height: 70 } });
    expect(a!.source).toBe('face_box');
    expect(a!.image.equals(b!.image)).toBe(true);
    const m = await sharp(a!.image).metadata();
    expect(m.width).toBe(a!.box.width);
  });

  it('clean=false keeps the printed lines', async () => {
    const img = await linedImage(400, 300);
    const raw = await extractPortrait(img, { faceBox: { x: 150, y: 100, width: 60, height: 70 }, clean: false });
    expect(raw!.cleaned).toBe(false);
  });

  it('falls back to the card layout for a flat card crop, and refuses anything else', async () => {
    const card = await linedImage(675, 425);
    expect((await extractPortrait(card))!.source).toBe('card_layout');
    const square = await linedImage(300, 300);
    expect(await extractPortrait(square)).toBeNull();
  });

  it('ignores a "face" that is not where the photo sits on a flat card', async () => {
    const card = await linedImage(675, 425);
    const r = await extractPortrait(card, { faceBox: { x: 450, y: 60, width: 90, height: 90 } });   // right side: printed text
    expect(r!.source).toBe('card_layout');
    const ok = await extractPortrait(card, { faceBox: { x: 100, y: 150, width: 90, height: 110 } });
    expect(ok!.source).toBe('face_box');
  });

  it('keeps the box inside the image', () => {
    const b = portraitBoxFromFace({ x: 5, y: 5, width: 50, height: 60 }, 100, 120);
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.left + b.width).toBeLessThanOrEqual(100);
    expect(b.top + b.height).toBeLessThanOrEqual(120);
  });
});
