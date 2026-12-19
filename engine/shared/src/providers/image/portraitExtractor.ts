/**
 * Cut the holder's portrait out of an ID-card image and (optionally) suppress the security
 * line pattern printed over it. Pure image processing with fixed parameters: the same image
 * always gives the same output. Nothing here decides a verification.
 *
 * Line suppression: a Maisha card prints thin dark wavy lines (guilloche) over the photo. A
 * grayscale closing (a max filter followed by a min filter) fills in every dark feature
 * narrower than the filter, which removes the lines, while wider dark areas (hair, clothes)
 * come back unchanged. It cannot invent detail the print never had: a dim, small card portrait
 * stays soft.
 */
import sharp from 'sharp';

export interface FaceBox { x: number; y: number; width: number; height: number }
export interface PortraitBox { left: number; top: number; width: number; height: number }

export interface PortraitResult {
  image: Buffer;               // PNG
  box: PortraitBox;            // in the input image's pixels
  cleaned: boolean;
  source: 'face_box' | 'card_layout';
}

/** Fractions of a rectified (about 1.59:1) Kenyan card, where the photo sits on the front. */
const CARD_LAYOUT_BOX = { x: 0.02, y: 0.24, w: 0.34, h: 0.74 };

/** A box around the face that takes in the hair and shoulders but not the text above the photo. */
export function portraitBoxFromFace(face: FaceBox, imgW: number, imgH: number): PortraitBox {
  const left = Math.max(0, Math.round(face.x - 0.45 * face.width));
  const right = Math.min(imgW, Math.round(face.x + 1.45 * face.width));
  const top = Math.max(0, Math.round(face.y - 0.5 * face.height));
  const bottom = Math.min(imgH, Math.round(face.y + 1.6 * face.height));
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

/**
 * On a flat card crop the photo is always in the left part of the card, so a "face" found
 * anywhere else is printed text or a pattern, not the holder. Reject it and use the layout.
 */
function faceIsWhereThePhotoIs(face: FaceBox, W: number, H: number): boolean {
  const cx = (face.x + face.width / 2) / W, cy = (face.y + face.height / 2) / H;
  return cx >= 0.03 && cx <= 0.42 && cy >= 0.3 && cy <= 0.9 && face.width / W <= 0.4;
}

function slide(src: Uint8Array, w: number, h: number, r: number, pick: (a: number, b: number) => number): Uint8Array {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = src[y * w + x];
    for (let k = -r; k <= r; k++) v = pick(v, src[y * w + Math.min(w - 1, Math.max(0, x + k))]);
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = tmp[y * w + x];
    for (let k = -r; k <= r; k++) v = pick(v, tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]);
    out[y * w + x] = v;
  }
  return out;
}

/** Grayscale closing of one channel: removes dark features thinner than about 2r+1 pixels. */
export function closeChannel(plane: Uint8Array, w: number, h: number, r: number): Uint8Array {
  return slide(slide(plane, w, h, r, Math.max), w, h, r, Math.min);
}

/** Suppress thin dark lines in an RGB image. Radius 2 clears lines up to about 4 px wide. */
export async function suppressSecurityLines(png: Buffer, radius = 2): Promise<Buffer> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info; const n = w * h;
  const out = Buffer.alloc(n * 3);
  for (let c = 0; c < 3; c++) {
    const plane = new Uint8Array(n);
    for (let i = 0; i < n; i++) plane[i] = data[3 * i + c];
    const closed = closeChannel(plane, w, h, radius);
    for (let i = 0; i < n; i++) out[3 * i + c] = closed[i];
  }
  return sharp(out, { raw: { width: w, height: h, channels: 3 } }).blur(0.8).png().toBuffer();
}

export async function extractPortrait(
  image: Buffer,
  opts: { faceBox?: FaceBox | null; clean?: boolean } = {},
): Promise<PortraitResult | null> {
  const meta = await sharp(image).metadata();
  if (!meta.width || !meta.height) return null;
  const W = meta.width, H = meta.height;
  let box: PortraitBox, source: PortraitResult['source'];
  const flatCard = W / H >= 1.45 && W / H <= 1.75;
  const faceOk = !!opts.faceBox && opts.faceBox.width > 20 && opts.faceBox.height > 20
    && (!flatCard || faceIsWhereThePhotoIs(opts.faceBox, W, H));
  if (faceOk && opts.faceBox) {
    box = portraitBoxFromFace(opts.faceBox, W, H); source = 'face_box';
  } else {
    if (!flatCard) return null;   // not a flat card crop: do not guess
    box = {
      left: Math.round(CARD_LAYOUT_BOX.x * W), top: Math.round(CARD_LAYOUT_BOX.y * H),
      width: Math.round(CARD_LAYOUT_BOX.w * W), height: Math.round(CARD_LAYOUT_BOX.h * H),
    };
    source = 'card_layout';
  }
  const crop = await sharp(image).extract(box).png().toBuffer();
  const clean = opts.clean !== false;
  return { image: clean ? await suppressSecurityLines(crop) : crop, box, cleaned: clean, source };
}
