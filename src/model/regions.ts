import type { Mark, Matrix, PageInfo, PdfQuad } from './types';
import { insetQuadVertical, insideDistance, normRect, quadsIntersect, rectToQuad, transformQuad } from './geometry';

/** Vertical inset applied to text-mark quads before they become Redact annotations (§6.3). */
export const TEXT_INSET = 0.15;

/** Page-space geometry of one mark: where text is removed, and where the black box goes. */
export type MarkRegion = { markId: string; page: number; kind: 'text' | 'area'; box: PdfQuad[]; removal: PdfQuad[] };

export function markGeometry(mark: Mark, transform: Matrix): { box: PdfQuad[]; removal: PdfQuad[] } {
  if (mark.kind === 'text') {
    const box = mark.quads.map((q) => transformQuad(transform, q));
    return { box, removal: box.map((q) => insetQuadVertical(q, TEXT_INSET)) };
  }
  const q = transformQuad(transform, rectToQuad(normRect(mark.rect)));
  return { box: [q], removal: [q] };
}

/**
 * Regions for every mark. With `charsOf` (page -> characters), text-mark removal bands are
 * adaptive; without it they use the fixed TEXT_INSET.
 */
export function markRegions(marks: Mark[], pages: PageInfo[], charsOf?: (page: number) => Array<{ quad: PdfQuad }>): MarkRegion[] {
  return marks.map((m) => {
    const g = markGeometry(m, pages[m.page].transform);
    if (m.kind === 'text' && charsOf) {
      const chars = charsOf(m.page);
      g.removal = g.box.map((q) => adaptiveRemoval(q, chars));
    }
    return { markId: m.id, page: m.page, kind: m.kind, ...g };
  });
}

/**
 * Adaptive vertical inset for a text-mark quad (§6.3 "no collateral damage"): start at
 * TEXT_INSET and grow the top/bottom inset until no character of a neighbouring line (centre
 * outside the quad) overlaps the removal band. The band keeps at least `minBand` of the height;
 * if neighbours still overlap, Check E reports it.
 */
export function adaptiveRemoval(q: PdfQuad, chars: Array<{ quad: PdfQuad }>, minBand = 0.2, margin = 0.03): PdfQuad {
  const ux = q[0], uy = q[1];
  const vx = q[4] - q[0], vy = q[5] - q[1];
  const h = Math.hypot(vx, vy);
  if (h < 1e-6) return q;
  const t = (x: number, y: number) => ((x - ux) * vx + (y - uy) * vy) / (h * h);
  let top = TEXT_INSET, bottom = TEXT_INSET;
  for (const c of chars) {
    const cx = (c.quad[0] + c.quad[2] + c.quad[4] + c.quad[6]) / 4;
    const cy = (c.quad[1] + c.quad[3] + c.quad[5] + c.quad[7]) / 4;
    if (insideDistance(q, cx, cy) > 0) continue; // a character of the marked line
    if (!quadsIntersect(c.quad, q)) continue;
    const ts = [0, 2, 4, 6].map((k) => t(c.quad[k], c.quad[k + 1]));
    const tmin = Math.min(...ts), tmax = Math.max(...ts);
    if (t(cx, cy) < 0.5) top = Math.max(top, tmax + margin);
    else bottom = Math.max(bottom, 1 - tmin + margin);
  }
  if (top + bottom > 1 - minBand) {
    const k = (1 - minBand) / (top + bottom);
    top *= k;
    bottom *= k;
  }
  const lerp = (a: number, b: number, s: number) => a + (b - a) * s;
  return [
    lerp(q[0], q[4], top), lerp(q[1], q[5], top),
    lerp(q[2], q[6], top), lerp(q[3], q[7], top),
    lerp(q[4], q[0], bottom), lerp(q[5], q[1], bottom),
    lerp(q[6], q[2], bottom), lerp(q[7], q[3], bottom),
  ];
}
