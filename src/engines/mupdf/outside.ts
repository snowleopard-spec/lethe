// Content outside a page's visible area (its crop box): kept in normal mode and never shown,
// so the app says so on opening. Counts what a reader could not have noticed: text whose
// glyphs start off the page, pictures that run well past its edge, and drawings with curves
// that lie wholly off it. Plain rectangles and lines (backgrounds, crop marks) are ignored.

import { mupdf, NO_STROKE } from './util';
import { isSimplePath, subpaths } from './checks';
import type { Matrix } from '../../model/types';

/** Pictures commonly run 3 mm (8.5 pt) past the edge for print; only more than that counts. */
const BLEED_PT = 10;
/** Rounding slack for text and drawings. */
const EDGE_PT = 1;

export function contentOutside(doc: mupdf.PDFDocument, i: number): boolean {
  const page = doc.loadPage(i);
  const [x0, y0, x1, y1] = page.getBounds();
  let found = false;
  let tiles = 0; // a pattern's cell is reported at its own position, not where it is painted
  const past = (b: number[], by: number) => b[0] < x0 - by || b[1] < y0 - by || b[2] > x1 + by || b[3] > y1 + by;
  const off = (b: number[]) => b[2] < x0 - EDGE_PT || b[3] < y0 - EDGE_PT || b[0] > x1 + EDGE_PT || b[1] > y1 + EDGE_PT;
  const text = (t: mupdf.Text, ctm: number[]) => {
    if (found || tiles || !past(t.getBounds(NO_STROKE, ctm as Matrix), EDGE_PT)) return;
    t.walk({
      showGlyph(_font: mupdf.Font, trm: number[], _glyph: number, unicode: number) {
        if (found || unicode === 0x20 || unicode === 0xa0) return;
        const [e, f] = [trm[4] * ctm[0] + trm[5] * ctm[2] + ctm[4], trm[4] * ctm[1] + trm[5] * ctm[3] + ctm[5]];
        found = off([e, f, e, f]);
      },
    });
  };
  const image = (_i: mupdf.Image, ctm: number[]) => {
    if (found || tiles) return;
    const xs = [ctm[4], ctm[4] + ctm[0], ctm[4] + ctm[2], ctm[4] + ctm[0] + ctm[2]];
    const ys = [ctm[5], ctm[5] + ctm[1], ctm[5] + ctm[3], ctm[5] + ctm[1] + ctm[3]];
    found = past([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], BLEED_PT);
  };
  const path = (p: mupdf.Path, ctm: number[]) => {
    if (found || tiles || !off(p.getBounds(NO_STROKE, ctm as Matrix))) return;
    found = !isSimplePath(subpaths(p, ctm as Matrix));
  };
  const dev = new mupdf.Device({
    fillText: text,
    strokeText: (t: mupdf.Text, _s: mupdf.StrokeState, ctm: number[]) => text(t, ctm),
    clipText: text,
    clipStrokeText: (t: mupdf.Text, _s: mupdf.StrokeState, ctm: number[]) => text(t, ctm),
    ignoreText: text,
    fillImage: image,
    fillImageMask: image,
    fillPath: (p: mupdf.Path, _eo: boolean, ctm: number[]) => path(p, ctm),
    strokePath: (p: mupdf.Path, _s: mupdf.StrokeState, ctm: number[]) => path(p, ctm),
    beginTile() { tiles++; return 0; },
    endTile() { tiles--; },
  });
  try {
    page.runPageContents(dev, mupdf.Matrix.identity);
    dev.close();
  } finally {
    page.destroy?.();
  }
  return found;
}
