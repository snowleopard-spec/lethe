// Check B2 for pattern fills. MuPDF redaction never edits a tiling pattern, and no engine
// extracts text from one, so a shape filled with a pattern that holds text or a picture keeps
// it under a mark unless the mark covers (and so removes) the whole shape. MuPDF also reports
// only the first cell of a repeated pattern, so its positions cannot be used directly.
//
// So the page is copied to a scratch document, each such pattern's content is replaced by one
// marker image filling its cell, and the page is traced: every marker says where a pattern with
// text or a picture is painted. Anything that cannot be read counts as holding something.

import { mupdf, NO_STROKE, nameOf, pageObject, withStream } from './util';
import { parseContent } from '../../pdf/content';
import type { Matrix, PdfQuad } from '../../model/types';
import { apply, invert, quadsIntersect, rectToQuad, transformQuad } from '../../model/geometry';

const SHOWS_TEXT = new Set(['Tj', 'TJ', "'", '"']);

/** The dictionaries drawn from by these resources: forms, soft-mask groups, patterns, Type 3 fonts. */
function* children(resources: mupdf.PDFObject): Generator<{ kind: 'form' | 'pattern' | 'type3' | 'image' | 'unknown'; ref: mupdf.PDFObject }> {
  const values = (d: mupdf.PDFObject) => { const out: mupdf.PDFObject[] = []; if (d.isDictionary()) d.forEach((v) => out.push(v)); return out; };
  for (const x of values(resources.get('XObject'))) {
    const st = nameOf(x.get('Subtype'));
    yield { kind: st === 'Form' ? 'form' : st === 'Image' ? 'image' : 'unknown', ref: x };
  }
  for (const g of values(resources.get('ExtGState'))) {
    const group = g.get('SMask').get('G');
    if (!group.isNull()) yield { kind: 'form', ref: group };
  }
  for (const p of values(resources.get('Pattern'))) if (p.get('PatternType').valueOf() === 1) yield { kind: 'pattern', ref: p };
  for (const f of values(resources.get('Font'))) if (nameOf(f.get('Subtype')) === 'Type3') yield { kind: 'type3', ref: f };
}

/** Whether a pattern can paint text or a picture, itself or through anything it uses. */
function holdsTextOrPicture(pattern: mupdf.PDFObject): boolean {
  const seen = new Set<number>();
  const visit = (o: mupdf.PDFObject): boolean => {
    if (!o.isIndirect() || !o.isStream()) return true; // not readable as content
    if (seen.has(o.asIndirect())) return false;
    seen.add(o.asIndirect());
    const res = o.get('Resources');
    const ops = withStream(o, false, parseContent);
    if (ops.some((x) => SHOWS_TEXT.has(x.op) || x.op === 'BI')) return true;
    if (!res.isDictionary()) return ops.some((x) => x.op === 'Do' || x.op === 'gs' || x.op === 'scn' || x.op === 'SCN');
    for (const c of children(res)) {
      if (c.kind === 'image' || c.kind === 'unknown') return true;
      if (c.kind !== 'type3' && visit(c.ref)) return true; // a Type 3 font paints only through text
    }
    return false;
  };
  try { return visit(pattern); } catch { return true; }
}

/** The patterns that hold text or a picture among everything a page draws, by object number. */
function patternsWithContent(page: mupdf.PDFObject): Map<number, mupdf.PDFObject> {
  const found = new Map<number, mupdf.PDFObject>();
  const seen = new Set<number>();
  const visit = (resources: mupdf.PDFObject) => {
    if (!resources.isDictionary()) return;
    for (const c of children(resources)) {
      if (c.kind === 'image' || c.kind === 'unknown') continue;
      if (c.ref.isIndirect()) {
        const n = c.ref.asIndirect();
        if (seen.has(n)) continue;
        seen.add(n);
        if (c.kind === 'pattern' && holdsTextOrPicture(c.ref)) { found.set(n, c.ref); continue; }
      }
      visit(c.ref.get('Resources'));
    }
  };
  visit(page.getInheritable('Resources'));
  return found;
}

const unit: PdfQuad = [0, 0, 1, 0, 0, 1, 1, 1];
/** For an area that cannot be worked out: touches every mark, so the check fails. */
const EVERYWHERE: PdfQuad = [-1e7, -1e7, 1e7, -1e7, -1e7, 1e7, 1e7, 1e7];
/** The marker image's size: no real image is one pixel high and this wide. */
const MARKER_W = 32_749;

/** Where something is painted (page space): inside `place`, and inside every known clip. */
export type Painted = { place: PdfQuad; clips: PdfQuad[] };

export const paintsUnder = (p: Painted, q: PdfQuad): boolean => quadsIntersect(p.place, q) && p.clips.every((c) => quadsIntersect(c, q));

type Tile = Painted & { inverse: Matrix | null; cell: number[] };

/**
 * Device callbacks that follow clips and repeated patterns while a page is traced. MuPDF runs
 * a repeated pattern's content once, at its first cell: what it paints may appear anywhere in
 * the area the pattern fills. A pattern that fits in single cells is run where it is drawn.
 */
export class PaintTracker {
  private clips: Array<PdfQuad | null> = []; // bounds of the clips in force; null: not known
  private tiles: Tile[] = [];

  private rect(r: number[]): PdfQuad { return rectToQuad({ x0: r[0], y0: r[1], x1: r[2], y1: r[3] }); }

  readonly callbacks = {
    clipPath: (path: mupdf.Path, _eo: boolean, ctm: number[]) => { this.clips.push(this.rect(path.getBounds(NO_STROKE, ctm as Matrix))); },
    clipStrokePath: (path: mupdf.Path, stroke: mupdf.StrokeState, ctm: number[]) => { this.clips.push(this.rect(path.getBounds(stroke, ctm as Matrix))); },
    clipText: () => { this.clips.push(null); },
    clipStrokeText: () => { this.clips.push(null); },
    clipImageMask: (_image: mupdf.Image, ctm: number[]) => { this.clips.push(transformQuad(ctm as Matrix, unit)); },
    endMask: () => { this.clips.push(null); }, // a finished soft mask acts as a clip until popClip
    popClip: () => { this.clips.pop(); },
    beginTile: (area: number[], view: number[], _xs: number, _ys: number, ctm: number[]) => {
      let inverse: Matrix | null = null;
      try { inverse = invert(ctm as Matrix); } catch { /* flat pattern: no cell coordinates */ }
      const filled = transformQuad(ctm as Matrix, this.rect(area));
      this.tiles.push({ place: filled.every(Number.isFinite) ? filled : EVERYWHERE, clips: this.known(), inverse, cell: view });
      return 0;
    },
    endTile: () => { this.tiles.pop(); },
  };

  private known(): PdfQuad[] { return this.clips.filter((c) => c !== null); }

  get repeated(): boolean { return this.tiles.length > 0; }

  /**
   * Where something reported at `own` is painted. In a repeated pattern: the whole area the
   * outermost one fills, with the clips set outside it (clips inside belong to the first cell).
   */
  painted(own: PdfQuad): Painted {
    return this.tiles.length ? this.tiles[0] : { place: own, clips: this.known() };
  }

  /** Whether a page-space point lies on or beyond the edge of the pattern cell being run. */
  atCellEdge(x: number, y: number): boolean {
    const t = this.tiles[this.tiles.length - 1];
    if (!t?.inverse) return false;
    const [u, v] = apply(t.inverse, x, y);
    const [x0, y0, x1, y1] = t.cell;
    const ex = (x1 - x0) * 0.01, ey = (y1 - y0) * 0.01;
    return u <= x0 + ex || u >= x1 - ex || v <= y0 + ey || v >= y1 - ey;
  }
}

/** Where the page paints patterns that hold text or a picture (page space); empty for most pages. */
function paintedPatterns(doc: mupdf.PDFDocument, page: number): Painted[] {
  if (!patternsWithContent(pageObject(doc, page)).size) return [];
  const copy = new mupdf.PDFDocument();
  try {
    copy.graftPage(0, doc, page);
    const marker = copy.addStream(new Uint8Array(Math.ceil(MARKER_W / 8)), { Type: 'XObject', Subtype: 'Image', Width: MARKER_W, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 1 });
    for (const p of patternsWithContent(pageObject(copy, 0)).values()) {
      const b = p.get('BBox');
      const [x0, y0, x1, y1] = [0, 1, 2, 3].map((i) => b.get(i).asNumber());
      const res = copy.newDictionary(), xo = copy.newDictionary();
      xo.put('M', marker);
      res.put('XObject', xo);
      p.put('PaintType', 1);
      p.put('Resources', res);
      p.writeStream(`q ${x1 - x0} 0 0 ${y1 - y0} ${x0} ${y0} cm /M Do Q`);
    }
    const out: Painted[] = [];
    const track = new PaintTracker();
    const draw = (image: mupdf.Image, ctm: number[]) => {
      if (image.getWidth() !== MARKER_W || image.getHeight() !== 1) return;
      out.push(track.painted(transformQuad(ctm as Matrix, unit)));
    };
    const dev = new mupdf.Device({ ...track.callbacks, fillImage: draw, fillImageMask: draw });
    const p = copy.loadPage(0);
    p.runPageContents(dev, mupdf.Matrix.identity);
    dev.close();
    p.destroy?.();
    return out;
  } finally {
    copy.destroy?.();
  }
}

/** A test for one page: does a pattern that holds text or a picture paint inside this quad? */
export function patternUnder(doc: mupdf.PDFDocument, page: number): (q: PdfQuad) => boolean {
  let painted: Painted[];
  try {
    painted = paintedPatterns(doc, page);
  } catch (e) {
    if (/\bfailed\b|out of memory/i.test(String(e))) throw e; // memory: the app retries the run once
    return () => true; // cannot tell: fail
  }
  return (q) => painted.some((p) => paintsUnder(p, q));
}
