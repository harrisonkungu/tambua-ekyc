import { describe, it, expect } from 'vitest';
import { documentFaceRegions } from '@idswyft/shared';

describe('documentFaceRegions', () => {
  it('returns regions that stay inside the image, most likely portrait side first', () => {
    const r = documentFaceRegions(4000, 3000);
    expect(r[0]).toEqual({ left: 0, top: 0, width: 2000, height: 3000 });
    expect(r[1].left).toBe(2000);
    expect(r.length).toBeGreaterThanOrEqual(9);
    for (const x of r) {
      expect(x.left).toBeGreaterThanOrEqual(0);
      expect(x.top).toBeGreaterThanOrEqual(0);
      expect(x.left + x.width).toBeLessThanOrEqual(4000);
      expect(x.top + x.height).toBeLessThanOrEqual(3000);
      expect(x.width).toBeGreaterThan(0);
      expect(x.height).toBeGreaterThan(0);
    }
  });

  it('handles tiny and invalid sizes without producing empty or out-of-range crops', () => {
    for (const x of documentFaceRegions(3, 3)) {
      expect(x.width).toBeGreaterThanOrEqual(1);
      expect(x.left + x.width).toBeLessThanOrEqual(3);
    }
    expect(documentFaceRegions(0, 100)).toEqual([]);
    expect(documentFaceRegions(100, NaN)).toEqual([]);
  });
});
