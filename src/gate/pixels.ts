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
 * Which rows of two rasters with the same layout differ in any byte (1 = differs). Compares
 * 32-bit words where both buffers allow it, bytes elsewhere (SPEC_C C3). Null if no row
 * differs.
 */
function differingRows(a: Raster, b: Raster): Uint8Array | null {
  const rowBytes = a.width * a.n, h = a.height;
  const da = a.data, db = b.data;
  const rows = new Uint8Array(h);
  let any = false;
  const aligned = da.byteOffset % 4 === 0 && db.byteOffset % 4 === 0;
  const wa = aligned ? new Uint32Array(da.buffer, da.byteOffset, da.byteLength >>> 2) : null;
  const wb = aligned ? new Uint32Array(db.buffer, db.byteOffset, db.byteLength >>> 2) : null;
  for (let y = 0; y < h; y++) {
    const s = y * rowBytes, e = s + rowBytes;
    let i = s, same = true;
    if (wa && wb) {
      const ws = (s + 3) >>> 2, we = e >>> 2;
      for (; i < ws * 4 && i < e; i++) if (da[i] !== db[i]) { same = false; break; }
      if (same) {
        for (let k = ws; k < we; k++) if (wa[k] !== wb[k]) { same = false; break; }
        if (same) for (i = Math.max(i, we * 4); i < e; i++) if (da[i] !== db[i]) { same = false; break; }
      }
    } else {
      for (; i < e; i++) if (da[i] !== db[i]) { same = false; break; }
    }
    if (!same) { rows[y] = 1; any = true; }
  }
  return any ? rows : null;
}

/**
 * Connected regions (8-neighbour) of pixels differing by more than `threshold` on any channel,
 * outside the mask, whose bounding box is larger than `maxSize`×`maxSize` device pixels.
 * Rect is returned in page units.
 *
 * With `shift` > 0, a differing pixel only counts if one side has no matching pixel within
 * `shift` pixels in the other render: content that moved by less than that passes, content
 * that was removed or added still fails.
 *
 * When both rasters have the same layout, rows that are byte-identical are skipped: a pixel
 * can only count if it differs, so this changes no result (SPEC_C C3).
 */
export function bigDiffRegions(a: Raster, b: Raster, mask: Uint8Array | null, threshold = 32, maxSize = 4, shift = 0): DiffRegion[] {
  const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
  let rows: Uint8Array | null = null;
  if (a.width === b.width && a.height === b.height && a.n === b.n) {
    rows = differingRows(a, b);
    if (!rows) return [];
  }
  const ad = a.data, bd = b.data, an = a.n, bn = b.n, aw = a.width, bw = b.width;
  // Channel stride within a pixel: 0 for grey (always channel 0), 1 for RGB(A).
  const ac = an < 3 ? 0 : 1, bc = bn < 3 ? 0 : 1;
  /** Whether `from`'s pixel (x, y) has a match within `shift` pixels in `to`. */
  const matchNear = (fd: Raster['data'], fw: number, fn: number, fc: number, td: Raster['data'], tw: number, tn: number, tc: number, x: number, y: number) => {
    const of = (y * fw + x) * fn;
    const f0 = fd[of], f1 = fd[of + fc], f2 = fd[of + 2 * fc];
    for (let dy = -shift; dy <= shift; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= h) continue;
      for (let dx = -shift; dx <= shift; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= w) continue;
        const ot = (ny * tw + nx) * tn;
        if (Math.abs(f0 - td[ot]) <= threshold && Math.abs(f1 - td[ot + tc]) <= threshold && Math.abs(f2 - td[ot + 2 * tc]) <= threshold) return true;
      }
    }
    return false;
  };
  let diff: Uint8Array | null = null;
  for (let y = 0; y < h; y++) {
    if (rows && !rows[y]) continue;
    const ra = y * aw, rb = y * bw;
    for (let x = 0; x < w; x++) {
      if (mask && mask[ra + x]) continue;
      const oa = (ra + x) * an, ob = (rb + x) * bn;
      if (Math.abs(ad[oa] - bd[ob]) > threshold || Math.abs(ad[oa + ac] - bd[ob + bc]) > threshold || Math.abs(ad[oa + 2 * ac] - bd[ob + 2 * bc]) > threshold) {
        if (!shift || !matchNear(ad, aw, an, ac, bd, bw, bn, bc, x, y) || !matchNear(bd, bw, bn, bc, ad, aw, an, ac, x, y)) {
          diff ??= new Uint8Array(w * h);
          diff[y * w + x] = 1;
        }
      }
    }
  }
  if (!diff) return [];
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

/** Mean absolute per-channel difference, in 0..255 units. Identical rows add 0 and are skipped. */
export function meanAbsDiff(a: Raster, b: Raster): number {
  const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
  const rows = a.width === b.width && a.height === b.height && a.n === b.n ? differingRows(a, b) : undefined;
  const ad = a.data, bd = b.data, an = a.n, bn = b.n;
  const ac = an < 3 ? 0 : 1, bc = bn < 3 ? 0 : 1;
  let sum = 0;
  for (let y = 0; y < h; y++) {
    if (rows === null || (rows && !rows[y])) continue; // identical rows add 0
    for (let x = 0; x < w; x++) {
      const oa = (y * a.width + x) * an, ob = (y * b.width + x) * bn;
      sum += Math.abs(ad[oa] - bd[ob]) + Math.abs(ad[oa + ac] - bd[ob + bc]) + Math.abs(ad[oa + 2 * ac] - bd[ob + 2 * bc]);
    }
  }
  return sum / (w * h * 3);
}
