#!/usr/bin/env node
// Make PII-masked copies of rectified Kenyan ID card crops (Maisha and older card).
// Usage: node devtools/dataset/mask_samples.mjs <input-dir> <output-dir>
//
// Solid boxes (not blur, which can be reversed) cover everything that identifies a person:
// portrait, names, numbers, dates, place names, the serial number and the whole MRZ band.
// What stays is the card's layout, colours, security-pattern art and logos, which is what a
// layout/template check needs. Boxes are fractions of the image, so they suit the rectified
// ~1.59:1 crops the portal produces; photos that are not rectified are skipped, not guessed at.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../engine/package.json', import.meta.url));
const sharp = require('sharp');

const BOXES = {
  front: [[0.0, 0.2, 1.0, 1.0]],                         // everything below the header band
  back: [[0, 0, 0.56, 0.53], [0.64, 0, 1, 0.15], [0.56, 0.15, 0.95, 0.53], [0, 0.54, 1, 1]], // incl. the ghost portrait
};
const [inDir, outDir] = process.argv.slice(2);
if (!inDir || !outDir) { console.error('usage: mask_samples.mjs <in> <out>'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
let done = 0, skipped = 0;
for (const f of fs.readdirSync(inDir).filter(n => /_(front|back)\.jpg$/.test(n))) {
  const side = f.includes('_front') ? 'front' : 'back';
  const img = sharp(path.join(inDir, f));
  const { width: W, height: H } = await img.metadata();
  const ratio = W / H;
  if (ratio < 1.5 || ratio > 1.7) { skipped++; console.log('skip (not a rectified card crop):', f); continue; }
  const overlays = await Promise.all(BOXES[side].map(async ([x0, y0, x1, y1]) => {
    const left = Math.round(x0 * W), top = Math.round(y0 * H);
    const width = Math.min(W - left, Math.round((x1 - x0) * W)), height = Math.min(H - top, Math.round((y1 - y0) * H));
    return { input: await sharp({ create: { width, height, channels: 3, background: '#7a7a7a' } }).png().toBuffer(), left, top };
  }));
  await img.composite(overlays).jpeg({ quality: 88 }).withMetadata({}).toFile(path.join(outDir, f.replace('.jpg', '_masked.jpg')));
  done++;
}
console.log(`masked ${done}, skipped ${skipped}`);
