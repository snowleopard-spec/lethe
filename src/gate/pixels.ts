// Pure pixel routines shared by checks B1, D and E2 (and run inside the PDFium worker for B1).

import type { PdfQuad, PdfRect } from '../model/types';
import { insideDistance, quadBBox } from '../model/geometry';

/**
 * `scale` maps page units to pixels; `sx`/`sy`, when given, override it per axis (PDFium's
 * binding floors the page size before scaling, so its bitmap is slightly squashed).
 */
export type Raster = { width: number; height: number; n: number; data: Uint8ClampedArray | Uint8Array; scale: number; sx?: number; sy?: number };

export const NEAR_BLACK = 16;

/**
 * B1: every device pixel inside `quad` (page space), at least 1 device pixel from its edge,
 * must have each colour channel ≤ 16. Returns the number of offending pixels.
 */
export function countNotBlack(r: Raster, quad: PdfQuad): { bad: number; total: number } {
  const sx = r.sx ?? r.scale, sy = r.sy ?? r.scale;
  const bb = quadBBox(quad);
  const x0 = Math.max(0, Math.floor(bb.x0 * sx)), x1 = Math.min(r.width - 1, Math.ceil(bb.x1 * sx));
  const y0 = Math.max(0, Math.floor(bb.y0 * sy)), y1 = Math.min(r.height - 1, Math.ceil(bb.y1 * sy));
  const inset = 1 / Math.min(sx, sy); // one device pixel, in page units
  let bad = 0, total = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (insideDistance(quad, (x + 0.5) / sx, (y + 0.5) / sy) < inset) continue;
      total++;
      const o = (y * r.width + x) * r.n;
      // Channels: first three (RGB or BGR; order does not matter for this test).
      if (r.data[o] > NEAR_BLACK || r.data[o + 1] > NEAR_BLACK || r.data[o + 2] > NEAR_BLACK) bad++;
    }
  }
  return { bad, total };
}

/** Boolean mask (1 = change allowed) from page-space quads grown by `growPx` device pixels. */
export function buildMask(width: number, height: number, scale: number, quads: PdfQuad[], growPx: number): Uint8Array {
  const m = new Uint8Array(width * height);
  const g = growPx / scale;
  for (const q of quads) {
    const bb = quadBBox(q);
    const x0 = Math.max(0, Math.floor((bb.x0 - g) * scale) - 1), x1 = Math.min(width - 1, Math.ceil((bb.x1 + g) * scale) + 1);
    const y0 = Math.max(0, Math.floor((bb.y0 - g) * scale) - 1), y1 = Math.min(height - 1, Math.ceil((bb.y1 + g) * scale) + 1);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        // Pixel square touches the grown quad if its centre is within g + half a diagonal.
        if (insideDistance(q, (x + 0.5) / scale, (y + 0.5) / scale) >= -(g + 0.7072 / scale)) m[y * width + x] = 1;
      }
    }
  }
  return m;
}

export type DiffRegion = { rect: PdfRect; pixels: number };

/**
 * Connected regions (8-neighbour) of pixels differing by more than `threshold` on any channel,
 * outside the mask, whose bounding box is larger than `maxSize`×`maxSize` device pixels.
 * Rect is returned in page units.
 */
/**
 * Regions where two renders differ. With `shift` > 0, a differing pixel only counts if one
 * side has no matching pixel within `shift` pixels in the other render: content that moved
 * by less than that passes, content that was removed or added still fails.
 */
export function bigDiffRegions(a: Raster, b: Raster, mask: Uint8Array | null, threshold = 32, maxSize = 4, shift = 0): DiffRegion[] {
  const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
  const diff = new Uint8Array(w * h);
  const px = (r: Raster, x: number, y: number, c: number) => r.data[(y * r.width + x) * r.n + (r.n < 3 ? 0 : c)];
  /** Whether `from`'s pixel (x, y) has a match within `shift` pixels in `to`. */
  const matchNear = (from: Raster, to: Raster, x: number, y: number) => {
    for (let dy = -shift; dy <= shift; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= h) continue;
      for (let dx = -shift; dx <= shift; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= w) continue;
        let same = true;
        for (let c = 0; c < 3 && same; c++) if (Math.abs(px(from, x, y, c) - px(to, nx, ny, c)) > threshold) same = false;
        if (same) return true;
      }
    }
    return false;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask && mask[y * a.width + x]) continue;
      const oa = (y * a.width + x) * a.n, ob = (y * b.width + x) * b.n;
      const ga = a.n < 3, gb = b.n < 3;
      for (let c = 0; c < 3; c++) {
        const va = a.data[oa + (ga ? 0 : c)], vb = b.data[ob + (gb ? 0 : c)];
        if (Math.abs(va - vb) > threshold) {
          if (!shift || !matchNear(a, b, x, y) || !matchNear(b, a, x, y)) diff[y * w + x] = 1;
          break;
        }
      }
    }
  }
  const out: DiffRegion[] = [];
  const stack: number[] = [];
  for (let i = 0; i < diff.length; i++) {
    if (diff[i] !== 1) continue;
    let minx = Infinity, miny = Infinity, maxx = -1, maxy = -1, count = 0;
    diff[i] = 2;
    stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w, y = (p - x) / w;
      count++;
      if (x < minx) minx = x; if (x > maxx) maxx = x;
      if (y < miny) miny = y; if (y > maxy) maxy = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (diff[q] === 1) { diff[q] = 2; stack.push(q); }
      }
    }
    if (maxx - minx + 1 > maxSize || maxy - miny + 1 > maxSize) {
      const s = a.scale;
      out.push({ rect: { x0: minx / s, y0: miny / s, x1: (maxx + 1) / s, y1: (maxy + 1) / s }, pixels: count });
    }
  }
  return out;
}

/** Mean absolute per-channel difference, in 0..255 units. */
export function meanAbsDiff(a: Raster, b: Raster): number {
  const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
  let sum = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const oa = (y * a.width + x) * a.n, ob = (y * b.width + x) * b.n;
    for (let c = 0; c < 3; c++) sum += Math.abs(a.data[oa + (a.n < 3 ? 0 : c)] - b.data[ob + (b.n < 3 ? 0 : c)]);
  }
  return sum / (w * h * 3);
}
