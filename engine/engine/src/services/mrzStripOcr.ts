/**
 * Second OCR pass over the machine-readable strip at the bottom of an ID card's back.
 *
 * The general back-of-ID OCR whitelists characters without `<`, so the MRZ filler is read as
 * letters and the long first line is often dropped. This pass crops the bottom of the card,
 * enlarges and flattens it, and reads it with a whitelist of exactly A-Z, 0-9 and `<`.
 * It returns text only: what the text means is decided by the deterministic readers in
 * `@idswyft/shared`, never here.
 */
import sharp from 'sharp';
import { logger } from '@/utils/logger.js';
import { readKenyaTd1, readKenyaLegacyMrz } from '@idswyft/shared';

let Tesseract: any = null;
try { Tesseract = await import('tesseract.js'); } catch { /* optional */ }

/** Bottom slices to try: the zone sits low, but its height varies with how the card is framed. */
const STRIPS = [0.42, 0.58];

export async function ocrMrzStrip(imageBuffer: Buffer): Promise<string> {
  if (!Tesseract) return '';
  const out: string[] = [];
  let worker: any = null;
  try {
    const meta = await sharp(imageBuffer).rotate().metadata();
    const w = meta.width ?? 0, h = meta.height ?? 0;
    if (!w || !h) return '';

    worker = await Tesseract.createWorker('eng', 1, { logger: () => {} });
    await worker.setParameters({
      tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<',
      tessedit_pageseg_mode: Tesseract.PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '0',
    });

    for (const frac of STRIPS) {
      const top = Math.floor(h * (1 - frac));
      const strip = await sharp(imageBuffer).rotate()
        .extract({ left: 0, top, width: w, height: h - top })
        .resize({ width: 2400, withoutEnlargement: false })
        .greyscale().normalise().sharpen()
        .png().toBuffer();
      const { data } = await worker.recognize(strip);
      if (data?.text) out.push(data.text);
    }
  } catch (err) {
    logger.warn('MRZ strip OCR failed', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    if (worker) await worker.terminate().catch(() => {});
  }
  return out.join('\n');
}


// ─── Line-by-line reading ──────────────────────────────────────────────────

/** What each of the three TD1 lines may contain: this is what stops a 9 being read as an H. */
const LINE_CHARSETS = [
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<',   // line 1: IDKEN + number
  '0123456789MFXKENB<',                     // line 2: dates, sex, KEN (Maisha) or a B-prefixed ID number (older card)
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ<',            // line 3: names
];

interface OcrLine { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }

/**
 * Finds the three machine-readable lines of a TD1 zone and reads each with a character set that
 * fits it. The text layout engine locates the lines (a fixed row threshold is fooled by the
 * card's own printing); each located line is then cropped and read alone as a single line.
 * Returns the three lines joined by newlines, or '' when three comparable lines are not found
 * (the caller falls back to the whole-strip read). Text only: what it means is decided by the
 * check-digit reader in @idswyft/shared.
 */
export async function ocrMrzLines(imageBuffer: Buffer): Promise<string> {
  if (!Tesseract) return '';
  let worker: any = null;
  try {
    const meta = await sharp(imageBuffer).rotate().metadata();
    const w = meta.width ?? 0, h = meta.height ?? 0;
    if (!w || !h) return '';

    const top = Math.floor(h * 0.42);
    const strip = await sharp(imageBuffer).rotate()
      .extract({ left: 0, top, width: w, height: h - top })
      .resize({ width: 2400, kernel: 'lanczos3' })
      .greyscale().normalise().sharpen()
      .png().toBuffer();

    worker = await Tesseract.createWorker('eng', 1, { logger: () => {} });
    await worker.setParameters({
      tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<',
      tessedit_pageseg_mode: Tesseract.PSM.SINGLE_BLOCK,
    });
    const first = await worker.recognize(strip);
    const found: OcrLine[] = ((first.data?.lines ?? []) as any[])
      .map((l) => ({ text: String(l.text ?? '').replace(/\s+/g, ''), bbox: l.bbox }))
      .filter((l) => l.bbox && l.text.length >= 20);
    if (found.length < 3) return '';

    // The MRZ is the last three long lines of similar width.
    found.sort((a, b) => a.bbox.y0 - b.bbox.y0);
    const lastThree = found.slice(-3);
    const widths = lastThree.map((l) => l.bbox.x1 - l.bbox.x0);
    if (Math.min(...widths) < Math.max(...widths) * 0.7) return '';

    const sm = sharp(strip);
    const sMeta = await sm.metadata();
    const sw = sMeta.width ?? 2400, sh = sMeta.height ?? 1;
    // All three lines of a TD1 zone share the same left and right edges, and the layout engine's
    // box for one line can clip its first character, so every line is cut to the widest extent.
    const spanX0 = Math.min(...lastThree.map((l) => l.bbox.x0));
    const spanX1 = Math.max(...lastThree.map((l) => l.bbox.x1));
    const padX = Math.round((spanX1 - spanX0) * 0.04);
    const lines: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { y0, y1 } = lastThree[i].bbox;
      const padY = Math.round((y1 - y0) * 0.35);
      const left = Math.max(0, spanX0 - padX), topY = Math.max(0, y0 - padY);
      const lw = Math.min(sw - left, spanX1 - spanX0 + 2 * padX), lh = Math.min(sh - topY, y1 - y0 + 2 * padY);
      const crop = await sharp(strip).extract({ left, top: topY, width: lw, height: lh })
        .extend({ top: 16, bottom: 16, left: 24, right: 24, background: '#ffffff' })
        .png().toBuffer();
      await worker.setParameters({
        tessedit_char_whitelist: LINE_CHARSETS[i],
        tessedit_pageseg_mode: Tesseract.PSM.SINGLE_LINE,
      });
      // A dropped or doubled character is the usual damage, so read the line a few ways and
      // keep the reading that is the right length (and, for the digit line, passes its check
      // digits). Cheap: each is one short line.
      const variants: Buffer[] = [
        crop,
        await sharp(crop).threshold(135).png().toBuffer(),
        await sharp(crop).resize({ width: Math.round((lw + 48) * 1.4), kernel: 'lanczos3' }).png().toBuffer(),
        await sharp(crop).resize({ width: Math.round((lw + 48) * 1.4), kernel: 'lanczos3' }).threshold(135).png().toBuffer(),
      ];
      let best = '', bestScore = -1;
      for (const v of variants) {
        const { data } = await worker.recognize(v);
        const text = (data?.text ?? '').replace(/\s+/g, '');
        let score = text.length === 30 ? 2 : 0 - Math.abs(text.length - 30) * 0.01;
        if (i === 1) {
          const r = readKenyaTd1(text);
          const legacy = r ? null : readKenyaLegacyMrz(text);
          if (r?.valid || legacy?.valid) score += 4;
          else if (r || legacy) score += 1;
        }
        if (score > bestScore) { best = text; bestScore = score; }
        if (score >= 6 || (i !== 1 && text.length === 30)) break;
      }
      lines.push(best);
    }
    return lines.join('\n');
  } catch (err) {
    logger.warn('MRZ line OCR failed', { error: err instanceof Error ? err.message : String(err) });
    return '';
  } finally {
    if (worker) await worker.terminate().catch(() => {});
  }
}
