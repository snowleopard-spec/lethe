// SPEC_C C3: the faster bigDiffRegions and meanAbsDiff must equal the old ones (differential test).
import { describe, it, expect } from 'vitest';
import { bigDiffRegions, meanAbsDiff, buildMask, type Raster, type DiffRegion } from '../../src/gate/pixels';

// ---- reference: the functions as they were before SPEC_C C3 ----
function oldBigDiffRegions(a: Raster, b: Raster, mask: Uint8Array | null, threshold = 32, maxSize = 4, shift = 0): DiffRegion[] {
  const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
  const diff = new Uint8Array(w * h);
  const px = (r: Raster, x: number, y: number, c: number) => r.data[(y * r.width + x) * r.n + (r.n < 3 ? 0 : c)];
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
function oldMeanAbsDiff(a: Raster, b: Raster): number {
  const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
  let sum = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const oa = (y * a.width + x) * a.n, ob = (y * b.width + x) * b.n;
    for (let c = 0; c < 3; c++) sum += Math.abs(a.data[oa + (a.n < 3 ? 0 : c)] - b.data[ob + (b.n < 3 ? 0 : c)]);
  }
  return sum / (w * h * 3);
}

// ---- inputs: seeded random rasters ----
function rng(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
}
type Kind = 'zero' | 'one' | 'many' | 'noise' | 'alpha';
/** A page-like raster: white with dark text-like bars. `offset` places the data at a byte offset (unaligned views). */
function page(r: () => number, width: number, height: number, n: number, offset = 0): Raster {
  const buf = new Uint8Array(width * height * n + offset);
  const data = buf.subarray(offset);
  data.fill(255);
  for (let k = 0; k < 12; k++) {
    const x0 = Math.floor(r() * width), y0 = Math.floor(r() * height), bw = 1 + Math.floor(r() * 9), bh = 1 + Math.floor(r() * 4);
    const v = Math.floor(r() * 80);
    for (let y = y0; y < Math.min(height, y0 + bh); y++) for (let x = x0; x < Math.min(width, x0 + bw); x++) for (let c = 0; c < n; c++) data[(y * width + x) * n + c] = c === 3 ? 255 : v;
  }
  return { width, height, n, data, scale: 2 };
}
function copyAs(src: Raster, n: number, offset = 0, width = src.width, height = src.height): Raster {
  const buf = new Uint8Array(width * height * n + offset);
  const data = buf.subarray(offset);
  data.fill(255);
  for (let y = 0; y < Math.min(height, src.height); y++) for (let x = 0; x < Math.min(width, src.width); x++) {
    const o = (y * src.width + x) * src.n, t = (y * width + x) * n;
    if (n < 3) data[t] = src.data[o];
    else for (let c = 0; c < n; c++) data[t + c] = c === 3 ? 255 : src.data[o + (src.n < 3 ? 0 : c)];
  }
  return { width, height, n, data, scale: src.scale };
}
function inject(r: () => number, ras: Raster, kind: Kind): void {
  const { width: w, height: h, n, data } = ras;
  const set = (x: number, y: number, v: number) => { for (let c = 0; c < Math.min(n, 3); c++) data[(y * w + x) * n + c] = v; };
  if (kind === 'one') set(Math.floor(r() * w), Math.floor(r() * h), 0);
  if (kind === 'many') for (let k = 0; k < 8; k++) {
    const x0 = Math.floor(r() * w), y0 = Math.floor(r() * h), s = 1 + Math.floor(r() * 8);
    for (let y = y0; y < Math.min(h, y0 + s); y++) for (let x = x0; x < Math.min(w, x0 + s); x++) set(x, y, Math.floor(r() * 256));
  }
  if (kind === 'noise') for (let i = 0; i < data.length; i += n) if (r() < 0.05) data[i] = Math.max(0, data[i] - Math.floor(r() * 40));
  if (kind === 'alpha' && n === 4) for (let i = 3; i < data.length; i += 4) if (r() < 0.1) data[i] = 0;
}

describe('bigDiffRegions and meanAbsDiff equal the old versions (SPEC_C C3)', () => {
  const sizes: Array<[number, number]> = [[37, 23], [61, 41], [64, 32], [1, 1], [5, 3]];
  const layouts: Array<[number, number, number, number]> = [[3, 3, 0, 0], [1, 1, 0, 0], [4, 4, 0, 0], [3, 1, 0, 0], [1, 3, 0, 0], [3, 3, 1, 1], [3, 3, 1, 2], [4, 4, 2, 0]];
  const kinds: Kind[] = ['zero', 'one', 'many', 'noise', 'alpha'];
  let seed = 1;
  for (const [w, h] of sizes) for (const [na, nb, offA, offB] of layouts) for (const kind of kinds) {
    it(`${w}×${h}, n ${na}/${nb}, offsets ${offA}/${offB}, ${kind}`, () => {
      const r = rng(seed++);
      const a = page(r, w, h, na, offA);
      const b = copyAs(a, nb, offB);
      inject(r, b, kind);
      const quads = [[2, 2, 9, 2, 2, 7, 9, 7]] as Array<[number, number, number, number, number, number, number, number]>;
      for (const mask of [null, buildMask(a.width, a.height, a.scale, quads, 2)]) {
        for (const shift of [0, 3]) {
          for (const [threshold, maxSize] of [[32, 4], [0, 0], [32, 0]]) {
            expect(bigDiffRegions(a, b, mask, threshold, maxSize, shift)).toEqual(oldBigDiffRegions(a, b, mask, threshold, maxSize, shift));
          }
        }
      }
      expect(meanAbsDiff(a, b)).toBe(oldMeanAbsDiff(a, b));
      expect(meanAbsDiff(b, a)).toBe(oldMeanAbsDiff(b, a));
    });
  }

  it('rasters of different sizes take the general path, as before', () => {
    const r = rng(99);
    const a = page(r, 40, 30, 3);
    const b = copyAs(a, 3, 0, 43, 28);
    inject(r, b, 'many');
    for (const shift of [0, 3]) expect(bigDiffRegions(a, b, null, 32, 4, shift)).toEqual(oldBigDiffRegions(a, b, null, 32, 4, shift));
    expect(meanAbsDiff(a, b)).toBe(oldMeanAbsDiff(a, b));
  });

  it('empty rasters', () => {
    const e: Raster = { width: 0, height: 0, n: 3, data: new Uint8Array(0), scale: 2 };
    expect(bigDiffRegions(e, e, null)).toEqual(oldBigDiffRegions(e, e, null));
    expect(meanAbsDiff(e, e)).toBe(oldMeanAbsDiff(e, e));
  });
});
