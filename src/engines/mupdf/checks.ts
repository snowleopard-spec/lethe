// Checks B (B1–B3), D and E run with MuPDF (§7.3, §7.5, §7.6).

import { mupdf, pageChars, renderPage, timeInto, type Stats } from './util';
import { unchangedPages } from './samepage';
import { PaintTracker, paintsUnder, patternUnder } from './patterns';
import type { Char, GateDetail, Matrix, PdfQuad } from '../../model/types';
import { groupByPage, type MarkRegion } from '../../model/regions';
import { apply, invert, quadBBox, quadCenter, quadsIntersect, rectToQuad, insideDistance } from '../../model/geometry';
import { countNotBlack, buildMask, bigDiffRegions, meanAbsDiff } from '../../gate/pixels';

const byPage = groupByPage<MarkRegion>;

const fmt = (n: number) => `page ${n + 1}`;

/** B1 with MuPDF: render at 2× and require near-black under every mark. */
export function checkB1(doc: mupdf.PDFDocument, regions: MarkRegion[], scale = 2): GateDetail[] {
  const out: GateDetail[] = [];
  for (const [page, list] of byPage(regions)) {
    const r = renderPage(doc, page, scale);
    for (const reg of list) {
      for (const q of reg.box) {
        const { bad, total } = countNotBlack(r, q);
        if (bad > 0) out.push({ page, markId: reg.markId, engine: 'mupdf', region: quadBBox(q), message: `${fmt(page)}: ${bad} of ${total} pixels under the mark are not black (MuPDF render)` });
      }
    }
  }
  return out;
}

function unitQuad(ctm: Matrix): PdfQuad {
  const [a, b] = apply(ctm, 0, 0), [c, d] = apply(ctm, 1, 0), [e, f] = apply(ctm, 0, 1), [g, h] = apply(ctm, 1, 1);
  return [a, b, c, d, e, f, g, h];
}

/** Under each mark, every covered image pixel (1 px inset) must be one colour, tolerance 4/255. */
function uniformUnder(pm: mupdf.Pixmap, ctm: Matrix, q: PdfQuad): { ok: boolean; pixels: number } {
  // getNumberOfComponents() is MuPDF's n, which already counts the alpha channel: a mask is one
  // channel (alpha only). Adding getAlpha() again read masks with the wrong stride, testing the
  // wrong pixels and none past the middle row (found 2026-12-19).
  const w = pm.getWidth(), h = pm.getHeight(), n = pm.getNumberOfComponents(), stride = pm.getStride();
  const px = pm.getPixels();
  let inv: Matrix;
  try { inv = invert(ctm); } catch { return { ok: true, pixels: 0 }; }
  let ux0 = Infinity, uy0 = Infinity, ux1 = -Infinity, uy1 = -Infinity;
  for (let k = 0; k < 8; k += 2) {
    const [u, v] = apply(inv, q[k], q[k + 1]);
    ux0 = Math.min(ux0, u * w); ux1 = Math.max(ux1, u * w);
    uy0 = Math.min(uy0, v * h); uy1 = Math.max(uy1, v * h);
  }
  const x0 = Math.max(0, Math.floor(ux0)), x1 = Math.min(w - 1, Math.ceil(ux1));
  const y0 = Math.max(0, Math.floor(uy0)), y1 = Math.min(h - 1, Math.ceil(uy1));
  const lo = new Array(n).fill(255), hi = new Array(n).fill(0);
  let count = 0;
  const inside = (u: number, v: number) => { const [x, y] = apply(ctm, u / w, v / h); return insideDistance(q, x, y) >= 0; };
  const covered = (u: number, v: number) => inside(u - 1, v - 1) && inside(u + 2, v - 1) && inside(u - 1, v + 2) && inside(u + 2, v + 2);
  for (let v = y0; v <= y1; v++) {
    // The covered pixels of a row are one run (the mark is convex): find its two ends, then
    // read the pixels between them without testing each one's position.
    let ua = x0, ub = x1;
    while (ua <= ub && !covered(ua, v)) ua++;
    while (ub > ua && !covered(ub, v)) ub--;
    for (let u = ua; u <= ub; u++) {
      count++;
      const o = v * stride + u * n;
      for (let c = 0; c < n; c++) { const val = px[o + c]; if (val < lo[c]) lo[c] = val; if (val > hi[c]) hi[c] = val; }
    }
  }
  if (!count) return { ok: true, pixels: 0 };
  for (let c = 0; c < n; c++) if (hi[c] - lo[c] > 4) return { ok: false, pixels: count };
  return { ok: true, pixels: count };
}

/** B2: a pattern fill with text or a picture in it is painted under a mark (patterns.ts). */
export const PATTERN_MESSAGE = (page: number) => `Page ${page + 1}: a patterned fill with text or a picture extends beyond your box. Enlarge it or use Maximum mode.`;
export const PATTERN_TEXT_MESSAGE = (page: number) => `Page ${page + 1}: a patterned fill with text or a picture behind the marked text remains. Box it or use Maximum mode.`;

/**
 * B2: decode every image drawn under a mark, from the output file, and test its pixels; and
 * fail a mark over a pattern fill that holds text or a picture.
 */
export function checkB2(doc: mupdf.PDFDocument, regions: MarkRegion[]): GateDetail[] {
  const out: GateDetail[] = [];
  for (const [page, list] of byPage(regions)) {
    const inPattern = patternUnder(doc, page);
    for (const reg of list) {
      const q = reg.box.find(inPattern);
      if (q) out.push({ page, markId: reg.markId, engine: 'mupdf', region: quadBBox(q), message: reg.kind === 'text' ? PATTERN_TEXT_MESSAGE(page) : PATTERN_MESSAGE(page) });
    }
    const p = doc.loadPage(page);
    const test = (image: mupdf.Image, ctm: Matrix, what: string) => {
      const place = unitQuad(ctm);
      for (const reg of list) {
        for (const q of reg.box) {
          if (!quadsIntersect(place, q)) continue;
          const pm = image.toPixmap();
          const r = uniformUnder(pm, ctm, q);
          pm.destroy?.();
          if (!r.ok) out.push({ page, markId: reg.markId, engine: 'mupdf', region: quadBBox(q), message: `${fmt(page)}: ${what} pixels under the mark were not removed` });
          const mask = image.getMask();
          if (mask) {
            const mm = mask.toPixmap();
            const rm = uniformUnder(mm, ctm, q);
            mm.destroy?.();
            if (!rm.ok) out.push({ page, markId: reg.markId, engine: 'mupdf', region: quadBBox(q), message: `${fmt(page)}: soft-mask pixels under the mark were not removed` });
          }
        }
      }
    };
    const dev = new mupdf.Device({
      fillImage(image: mupdf.Image, ctm: number[]) { test(image, ctm as Matrix, 'image'); },
      fillImageMask(image: mupdf.Image, ctm: number[]) { test(image, ctm as Matrix, 'image-mask'); },
    });
    p.runPageContents(dev, mupdf.Matrix.identity);
    dev.close();
    p.destroy?.();
  }
  return out;
}

type Seg = { kind: 'line' | 'curve'; x0: number; y0: number; x1: number; y1: number };

export function subpaths(path: mupdf.Path, ctm: Matrix, implicitClose = false): Seg[][] {
  const subs: Seg[][] = [];
  let cur: Seg[] = [];
  let sx = 0, sy = 0, cx = 0, cy = 0;
  const T = (x: number, y: number) => apply(ctm, x, y);
  // A fill closes every subpath implicitly.
  const close = () => { if (implicitClose && cur.length && Math.hypot(cx - sx, cy - sy) > 1e-6) cur.push({ kind: 'line', x0: cx, y0: cy, x1: sx, y1: sy }); };
  path.walk({
    moveTo(x, y) { close(); if (cur.length) subs.push(cur); cur = []; [sx, sy] = T(x, y); cx = sx; cy = sy; },
    lineTo(x, y) { const [nx, ny] = T(x, y); cur.push({ kind: 'line', x0: cx, y0: cy, x1: nx, y1: ny }); cx = nx; cy = ny; },
    curveTo(_a, _b, _c, _d, x, y) { const [nx, ny] = T(x, y); cur.push({ kind: 'curve', x0: cx, y0: cy, x1: nx, y1: ny }); cx = nx; cy = ny; },
    closePath() { if (Math.hypot(cx - sx, cy - sy) > 1e-6) cur.push({ kind: 'line', x0: cx, y0: cy, x1: sx, y1: sy }); cx = sx; cy = sy; },
  });
  close();
  if (cur.length) subs.push(cur);
  return subs.map((s) => s.filter((g) => g.kind === 'curve' || Math.hypot(g.x1 - g.x0, g.y1 - g.y0) > 1e-6));
}

const axisAligned = (g: Seg) => g.kind === 'line' && (Math.abs(g.x1 - g.x0) < 0.01 || Math.abs(g.y1 - g.y0) < 0.01);

function isAxisRect(s: Seg[]): boolean {
  if (s.length !== 4 || !s.every(axisAligned)) return false;
  // Alternating horizontal and vertical edges, closed.
  const horiz = s.map((g) => Math.abs(g.y1 - g.y0) < 0.01);
  return horiz[0] !== horiz[1] && horiz[1] !== horiz[2] && horiz[2] !== horiz[3] &&
    Math.hypot(s[3].x1 - s[0].x0, s[3].y1 - s[0].y0) < 0.01;
}

/** A path is a "simple shape" (§7.3 B3) if it is one straight line, or made only of axis-aligned rectangles and lines. */
export function isSimplePath(subs: Seg[][]): boolean {
  const nonEmpty = subs.filter((s) => s.length > 0);
  if (nonEmpty.length === 0) return true;
  if (nonEmpty.length === 1 && nonEmpty[0].length === 1 && nonEmpty[0][0].kind === 'line') return true;
  return nonEmpty.every((s) => isAxisRect(s) || (s.length === 1 && axisAligned(s[0])));
}

export const B3_MESSAGE = (page: number) => `Page ${page + 1}: a drawing extends beyond your box. Enlarge it or use Maximum mode.`;
/** B3 under a text mark: there is no box to enlarge (owner's log, 2026-12-19). */
export const B3_TEXT_MESSAGE = (page: number) => `Page ${page + 1}: a curved shape behind the marked text remains. Box it or use Maximum mode.`;

/**
 * B3: remaining line art under a mark must be simple shapes. A drawing in a repeated pattern is
 * under every mark that the pattern's filled area touches, whichever cell the mark is over;
 * there, separate straight lines that cross the cell from edge to edge (a hatch) are simple too.
 */
export function checkB3(doc: mupdf.PDFDocument, regions: MarkRegion[]): GateDetail[] {
  const out: GateDetail[] = [];
  const hairline = new mupdf.StrokeState({ lineCap: 'Butt', lineJoin: 'Miter', lineWidth: 0, miterLimit: 10 });
  for (const [page, list] of byPage(regions)) {
    const p = doc.loadPage(page);
    const seen = new Set<string>();
    const track = new PaintTracker();
    const test = (path: mupdf.Path, ctm: Matrix, stroke: mupdf.StrokeState, fill: boolean) => {
      const b = path.getBounds(stroke, ctm);
      const bq = rectToQuad({ x0: b[0], y0: b[1], x1: b[2], y1: b[3] });
      const where = track.repeated ? track.painted(bq) : { place: bq, clips: [] };
      let simple: boolean | null = null; // worked out once, and only if a mark is touched
      for (const reg of list) {
        if (seen.has(reg.markId) || !reg.box.some((q) => paintsUnder(where, q))) continue;
        if (simple === null) {
          const subs = subpaths(path, ctm, fill);
          simple = isSimplePath(subs) || (track.repeated && !fill && subs.every((s) => s.length === 0 || (s.length === 1 && s[0].kind === 'line' && track.atCellEdge(s[0].x0, s[0].y0) && track.atCellEdge(s[0].x1, s[0].y1))));
        }
        if (simple) break;
        seen.add(reg.markId);
        out.push({ page, markId: reg.markId, engine: 'mupdf', region: quadBBox(where.place), message: reg.kind === 'text' ? B3_TEXT_MESSAGE(page) : B3_MESSAGE(page) });
      }
    };
    const dev = new mupdf.Device({
      ...track.callbacks,
      fillPath(path: mupdf.Path, _eo: boolean, ctm: number[]) { test(path, ctm as Matrix, hairline, true); },
      strokePath(path: mupdf.Path, stroke: mupdf.StrokeState, ctm: number[]) { test(path, ctm as Matrix, stroke, false); },
    });
    p.runPageContents(dev, mupdf.Matrix.identity);
    dev.close();
    p.destroy?.();
  }
  return out;
}

// ---------- Check E ----------

/**
 * Characters of `before` with no counterpart in `after` (same char, centre within ~0.5 pt).
 *
 * The pool is keyed by character, then x cell, then y cell (cells of 0.5 pt, Math.round of
 * twice the centre). Nested maps instead of "c|x|y" strings (SPEC_C C3): Map keys compare
 * with SameValueZero, so -0/0 and NaN behave as they did in the strings.
 */
export function missingChars(before: Char[], after: Char[]): number[] {
  const pool = new Map<string, Map<number, Map<number, number>>>();
  for (const c of after) {
    const q = c.quad;
    const x = Math.round(((q[0] + q[2] + q[4] + q[6]) / 4) * 2), y = Math.round(((q[1] + q[3] + q[5] + q[7]) / 4) * 2);
    let byX = pool.get(c.c);
    if (!byX) { byX = new Map(); pool.set(c.c, byX); }
    for (let dx = -1; dx <= 1; dx++) {
      let byY = byX.get(x + dx);
      if (!byY) { byY = new Map(); byX.set(x + dx, byY); }
      for (let dy = -1; dy <= 1; dy++) byY.set(y + dy, (byY.get(y + dy) ?? 0) + 1);
    }
  }
  const missing: number[] = [];
  for (let i = 0; i < before.length; i++) {
    const c = before[i];
    if (/\s/.test(c.c)) continue;
    const q = c.quad;
    const x = Math.round(((q[0] + q[2] + q[4] + q[6]) / 4) * 2), y = Math.round(((q[1] + q[3] + q[5] + q[7]) / 4) * 2);
    const byY = pool.get(c.c)?.get(x);
    const n = byY?.get(y) ?? 0;
    if (n > 0) byY!.set(y, n - 1);
    else missing.push(i);
  }
  return missing;
}

/** Which removed characters a mark explains (E1 rules). Returns indexes into `chars`. */
export function allowedRemovals(chars: Char[], missing: number[], list: MarkRegion[]): Set<number> {
  const allowed = new Set<number>();
  // Lines that hold a "marked character": a char whose centre lies inside a text mark's box.
  const markedLines = new Map<string, Set<number>>();
  for (const reg of list) {
    if (reg.kind !== 'text') continue;
    const lines = new Set<number>();
    for (const ch of chars) {
      const [x, y] = quadCenter(ch.quad);
      if (reg.box.some((q) => insideDistance(q, x, y) > 0)) lines.add(ch.line);
    }
    markedLines.set(reg.markId, lines);
  }
  for (const i of missing) {
    const ch = chars[i];
    for (const reg of list) {
      if (!reg.box.some((q) => quadsIntersect(ch.quad, q))) continue;
      if (reg.kind === 'area' || markedLines.get(reg.markId)!.has(ch.line)) { allowed.add(i); break; }
    }
  }
  return allowed;
}

export type EResult = { e1: GateDetail[]; e2: GateDetail[] };

/**
 * E2 ignores content that moved by up to this many points. MuPDF's rewrite can nudge a
 * glyph by a fraction of a point on lines nobody marked (owner's log, 2026-12-17: 1–2 pt
 * slivers); E1 already accepts characters within about 1.25 pt.
 */
export const E2_SHIFT_PT = 1.5;

/**
 * `beforeChars` / `afterChars` give each page's characters (the engine passes its cache, so
 * text already extracted for marking and Check A is not extracted again; SPEC_C C3).
 */
export function checkE(
  working: mupdf.PDFDocument, output: mupdf.PDFDocument, regions: MarkRegion[], scale = 2, stats?: Stats,
  beforeChars: (page: number) => Char[] = (p) => pageChars(working, p),
  afterChars: (page: number) => Char[] = (p) => pageChars(output, p),
  /** E2 only renders pages not proven to draw the same (samepage.ts). Off: render every page. */
  skipUnchanged = true,
): EResult {
  const e1: GateDetail[] = [], e2: GateDetail[] = [];
  const pages = byPage(regions);
  const n = working.countPages();
  if (output.countPages() !== n) {
    e1.push({ message: `The output has ${output.countPages()} pages; the document had ${n}` });
    return { e1, e2 };
  }
  const same = skipUnchanged ? timeInto(stats, 'same', () => unchangedPages(working, output)) : new Array<boolean>(n).fill(false);
  if (stats) stats['pages-rendered'] = same.filter((s) => !s).length;
  for (let page = 0; page < n; page++) {
    const list = pages.get(page) ?? [];
    const before = timeInto(stats, 'chars', () => beforeChars(page));
    const after = timeInto(stats, 'chars', () => afterChars(page));
    const missing = timeInto(stats, 'text', () => missingChars(before, after));
    const allowed = timeInto(stats, 'text', () => allowedRemovals(before, missing, list));
    const lost = missing.filter((i) => !allowed.has(i));
    if (lost.length) {
      // Group lost characters by line for a readable message.
      const byLine = new Map<number, number[]>();
      for (const i of lost) { const l = byLine.get(before[i].line); if (l) l.push(i); else byLine.set(before[i].line, [i]); }
      for (const idx of byLine.values()) {
        let r = quadBBox(before[idx[0]].quad);
        for (const i of idx) { const b = quadBBox(before[i].quad); r = { x0: Math.min(r.x0, b.x0), y0: Math.min(r.y0, b.y0), x1: Math.max(r.x1, b.x1), y1: Math.max(r.y1, b.y1) }; }
        e1.push({ page, engine: 'mupdf', region: r, message: `${fmt(page)}: unmarked text was removed: "${idx.map((i) => before[i].c).join('')}"` });
      }
    }
    // E2: pixels outside marks and explained glyph boxes must not change. A page proven to
    // draw the same in both files would give identical renders: nothing to compare.
    if (same[page]) continue;
    const ra = timeInto(stats, 'render', () => renderPage(working, page, scale));
    const rb = timeInto(stats, 'render', () => renderPage(output, page, scale));
    if (Math.abs(ra.width - rb.width) > 1 || Math.abs(ra.height - rb.height) > 1) {
      e2.push({ page, message: `${fmt(page)}: page size changed` });
      continue;
    }
    const quads: PdfQuad[] = [];
    for (const reg of list) quads.push(...reg.box);
    for (const i of allowed) quads.push(before[i].quad);
    const diffs = timeInto(stats, 'diff', () => bigDiffRegions(ra, rb, buildMask(ra.width, ra.height, scale, quads, 2), 32, 4, Math.round(E2_SHIFT_PT * scale)));
    for (const d of diffs.slice(0, 5)) {
      e2.push({ page, part: 'E2', engine: 'mupdf', region: d.rect, message: `${fmt(page)}: content outside the marks changed (${Math.round(d.rect.x1 - d.rect.x0)}×${Math.round(d.rect.y1 - d.rect.y0)} pt area)` });
    }
  }
  return { e1, e2 };
}

// ---------- Check D (Maximum mode) ----------

export function checkD(redacted: mupdf.PDFDocument, raster: mupdf.PDFDocument, dpi: number): GateDetail[] {
  const out: GateDetail[] = [];
  const n = redacted.countPages();
  if (raster.countPages() !== n) return [{ message: `The image file has ${raster.countPages()} pages; the document had ${n}` }];
  const s = dpi / 72;
  for (let page = 0; page < n; page++) {
    const a = renderPage(redacted, page, s);
    const b = renderPage(raster, page, s);
    if (Math.abs(a.width - b.width) > 2 || Math.abs(a.height - b.height) > 2) {
      out.push({ page, message: `${fmt(page)}: the page image has the wrong size or orientation` });
      continue;
    }
    const mean = meanAbsDiff(a, b);
    if (mean > 2) out.push({ page, message: `${fmt(page)}: the page image differs from the page (mean difference ${mean.toFixed(1)}/255)` });
    const regions = bigDiffRegions(a, b, null);
    if (regions.length) out.push({ page, region: regions[0].rect, message: `${fmt(page)}: ${regions.length} area(s) of the page image differ from the page` });
  }
  return out;
}

