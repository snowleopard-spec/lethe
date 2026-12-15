import type { Matrix, PdfQuad, PdfRect } from './types';

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export function concat(m: Matrix, n: Matrix): Matrix {
  // m then n (row-vector convention, as PDF/MuPDF)
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

export function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) throw new Error('singular matrix');
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -m[4] * a - m[5] * c, -m[4] * b - m[5] * d];
}

export function scale(sx: number, sy = sx): Matrix {
  return [sx, 0, 0, sy, 0, 0];
}

export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

export function transformQuad(m: Matrix, q: PdfQuad): PdfQuad {
  const [a, b] = apply(m, q[0], q[1]);
  const [c, d] = apply(m, q[2], q[3]);
  const [e, f] = apply(m, q[4], q[5]);
  const [g, h] = apply(m, q[6], q[7]);
  return [a, b, c, d, e, f, g, h];
}

export function rectToQuad(r: PdfRect): PdfQuad {
  return [r.x0, r.y0, r.x1, r.y0, r.x0, r.y1, r.x1, r.y1];
}

export function normRect(r: PdfRect): PdfRect {
  return { x0: Math.min(r.x0, r.x1), y0: Math.min(r.y0, r.y1), x1: Math.max(r.x0, r.x1), y1: Math.max(r.y0, r.y1) };
}

export function quadBBox(q: PdfQuad): PdfRect {
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

export function unionRect(a: PdfRect | null, b: PdfRect): PdfRect {
  if (!a) return { ...b };
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

export function rectsIntersect(a: PdfRect, b: PdfRect): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

export function growRect(r: PdfRect, d: number): PdfRect {
  return { x0: r.x0 - d, y0: r.y0 - d, x1: r.x1 + d, y1: r.y1 + d };
}

/** Polygon order of a quad: ul, ur, lr, ll. */
export function quadPolygon(q: PdfQuad): Array<[number, number]> {
  return [[q[0], q[1]], [q[2], q[3]], [q[6], q[7]], [q[4], q[5]]];
}

function project(poly: Array<[number, number]>, ax: number, ay: number): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const [x, y] of poly) {
    const p = x * ax + y * ay;
    if (p < lo) lo = p;
    if (p > hi) hi = p;
  }
  return [lo, hi];
}

/** Separating-axis test for two convex polygons; touching edges do not count. */
export function polygonsIntersect(a: Array<[number, number]>, b: Array<[number, number]>): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[(i + 1) % poly.length];
      const ax = y1 - y2, ay = x2 - x1;
      if (ax === 0 && ay === 0) continue;
      const [alo, ahi] = project(a, ax, ay);
      const [blo, bhi] = project(b, ax, ay);
      if (ahi <= blo + 1e-9 || bhi <= alo + 1e-9) return false;
    }
  }
  return true;
}

export function quadsIntersect(a: PdfQuad, b: PdfQuad): boolean {
  if (!rectsIntersect(quadBBox(a), quadBBox(b))) return false;
  return polygonsIntersect(quadPolygon(a), quadPolygon(b));
}

/** Signed distance from (x,y) to the inside of a convex quad: positive inside, in units. */
export function insideDistance(q: PdfQuad, x: number, y: number): number {
  const poly = quadPolygon(q);
  // orientation
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % 4];
    area += x1 * y2 - x2 * y1;
  }
  const sign = area >= 0 ? 1 : -1;
  let min = Infinity;
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % 4];
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 1e-12) continue;
    const cross = ((x2 - x1) * (y - y1) - (y2 - y1) * (x - x1)) * sign;
    min = Math.min(min, cross / len);
  }
  return min;
}

/** Shrink a quad along its own vertical direction by `frac` at top and bottom. */
export function insetQuadVertical(q: PdfQuad, frac: number): PdfQuad {
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  return [
    lerp(q[0], q[4], frac), lerp(q[1], q[5], frac),
    lerp(q[2], q[6], frac), lerp(q[3], q[7], frac),
    lerp(q[4], q[0], frac), lerp(q[5], q[1], frac),
    lerp(q[6], q[2], frac), lerp(q[7], q[3], frac),
  ];
}

export function quadCenter(q: PdfQuad): [number, number] {
  return [(q[0] + q[2] + q[4] + q[6]) / 4, (q[1] + q[3] + q[5] + q[7]) / 4];
}
