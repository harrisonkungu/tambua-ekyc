/**
 * Where to look for the holder's portrait on a photographed ID document when a pass over
 * the whole image finds no face. A portrait covers only a few percent of a full-frame
 * photo, below what the detector reliably resolves, so each region is cut out and
 * enlarged before detection. Regions are ordered most-likely first and may overlap.
 */
export interface FaceRegion { left: number; top: number; width: number; height: number }

const FRACTIONS: Array<[number, number, number, number]> = [
  // [left, top, width, height] as fractions of the image
  [0.0, 0.0, 0.5, 1.0],    // left half: the usual portrait side
  [0.5, 0.0, 0.5, 1.0],    // right half: cards with the portrait on the right
  [0.0, 0.15, 0.4, 0.85],  // left 40%, below the header band
  [0.6, 0.15, 0.4, 0.85],  // right 40%, below the header band
  // Tighter overlapping tiles. A phone photo often has the card filling only part of the
  // frame, so the portrait can sit anywhere in the left or right third; a tile about the
  // width of one portrait-plus-margin makes the face a large share of what is detected.
  [0.0, 0.2, 0.36, 0.7],
  [0.12, 0.2, 0.36, 0.7],
  [0.24, 0.2, 0.36, 0.7],
  [0.52, 0.2, 0.36, 0.7],
  [0.64, 0.2, 0.36, 0.7],
];

export function documentFaceRegions(width: number, height: number): FaceRegion[] {
  if (!(width > 0) || !(height > 0)) return [];
  return FRACTIONS.map(([l, t, w, h]) => ({
    left: Math.round(width * l),
    top: Math.round(height * t),
    width: Math.max(1, Math.min(width - Math.round(width * l), Math.round(width * w))),
    height: Math.max(1, Math.min(height - Math.round(height * t), Math.round(height * h))),
  }));
}
