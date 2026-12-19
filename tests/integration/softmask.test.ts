// Images with transparency under a box (owner's log 2026-12-19: Check B2 reported "soft-mask
// pixels under the mark were not removed"). Finding: MuPDF does blank an image's soft mask and
// stencil mask under the box, but B2 read MuPDF's mask pixmaps with the wrong channel count
// (n + alpha, where n already includes alpha): it tested the wrong pixels, so it raised false
// alarms and never looked past a mask's middle row. These tests check both directions:
// real redactions pass, and an output with the original mask put back fails, in the top and in
// the bottom half of the image.
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import * as mupdf from 'mupdf';
import { openSession, marksFrom, run } from './harness';
import { runGate } from '../../src/gate/gate';
import type { GateResult, Mark } from '../../src/model/types';

// 0.5 pt pixels (a 200 × 100 pt image), like a scanned stamp or signature.
const W = 400, H = 200;
type Kind = 'smask8' | 'smask8-inverted' | 'smask4' | 'stencil' | 'in-form';

/** One page; a random RGB image with a random mask drawn at x 100–300, y 500–600 (user space). */
function build(kind: Kind): Uint8Array {
  const doc = new mupdf.PDFDocument();
  let mask: mupdf.PDFObject;
  if (kind === 'stencil') {
    mask = doc.addRawStream(crypto.randomBytes(Math.ceil(W / 8) * H), { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ImageMask: true });
  } else if (kind === 'smask4') {
    mask = doc.addRawStream(crypto.randomBytes(Math.ceil(W / 2) * H), { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: 'DeviceGray', BitsPerComponent: 4 });
  } else {
    const extra = kind === 'smask8-inverted' ? { Decode: [1, 0] } : {};
    mask = doc.addRawStream(crypto.randomBytes(W * H), { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: 'DeviceGray', BitsPerComponent: 8, ...extra });
  }
  const img = doc.addRawStream(crypto.randomBytes(W * H * 3), { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, ...(kind === 'stencil' ? { Mask: mask } : { SMask: mask }) });
  let res: Record<string, unknown> = { XObject: { Im1: img } };
  let content = 'q 200 0 0 100 100 500 cm /Im1 Do Q';
  if (kind === 'in-form') {
    const form = doc.addStream('q 200 0 0 100 0 0 cm /Im1 Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 100], Matrix: [1, 0, 0, 1, 100, 500], Resources: { XObject: { Im1: img } } });
    res = { XObject: { Fx: form } };
    content = '/Fx Do';
  }
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, res, content));
  return doc.saveToBuffer('compress').asUint8Array().slice();
}

/** Page space (y down). The image spans y 192–292: one box in its top half, one in its bottom half. */
const TOP = { x0: 150, y0: 200, x1: 250, y1: 235 };
const BOTTOM = { x0: 150, y0: 250, x1: 250, y1: 285 };

const failures = (g: GateResult) => g.checks.filter((c) => !c.passed).flatMap((c) => c.details.map((d) => `${c.id}: ${d.message}`));

/** The image drawn on the page, reached through the form when there is one. */
function imageOf(doc: mupdf.PDFDocument): mupdf.PDFObject {
  const xo = doc.findPage(0).get('Resources', 'XObject');
  let found: mupdf.PDFObject | null = null;
  const visit = (x: mupdf.PDFObject, depth: number) => {
    x.resolve().forEach((v) => {
      if (found || depth > 4) return;
      const sub = v.get('Subtype');
      if (sub.isName() && sub.asName() === 'Image' && (!v.get('SMask').isNull() || !v.get('Mask').isNull())) found = v;
      else if (sub.isName() && sub.asName() === 'Form') visit(v.get('Resources', 'XObject'), depth + 1);
    });
  };
  visit(xo, 0);
  if (!found) throw new Error('no masked image');
  return found;
}
const maskKey = (img: mupdf.PDFObject) => (img.get('SMask').isNull() ? 'Mask' : 'SMask');

/** Gate an output produced some other way (here: tampered). */
async function regate(s: Awaited<ReturnType<typeof openSession>>, marks: Mark[], output: Uint8Array) {
  const { buildSearchList } = await import('../../src/pipeline/run');
  const searchList = await buildSearchList(s.engines, marks);
  const regions = await s.engines.mupdf.regions(marks);
  for (const e of ['mupdf', 'pdfjs', 'pdfium'] as const) await s.engines[e].load('output', output.slice());
  return runGate(s.engines, { marks, searchList, regions, mode: 'normal', dpi: 200 });
}

describe('image masks under a box', () => {
  for (const kind of ['smask8', 'smask8-inverted', 'smask4', 'stencil', 'in-form'] as Kind[]) {
    for (const [where, box] of [['top', TOP], ['bottom', BOTTOM]] as const) {
      it(`${kind}, box in the ${where} half: blanked by redaction; the original mask put back fails B`, async () => {
        const file = build(kind);
        const s = await openSession(file);
        const marks = await marksFrom(s, [{ area: box }]);
        const r = await run(s, marks);
        expect(failures(r.gate)).toEqual([]);
        // Tamper: point the output's image at a copy of the original mask object.
        const src = imageOf(new mupdf.PDFDocument(s.working.slice()));
        const out = new mupdf.PDFDocument(r.output.slice());
        const img = imageOf(out);
        img.put(maskKey(img), out.graftObject(src.get(maskKey(src))));
        const tampered = out.saveToBuffer('compress').asUint8Array().slice();
        const g = await regate(s, marks, tampered);
        expect(failures(g).some((m) => m === 'B: page 1: soft-mask pixels under the mark were not removed'), failures(g).join('\n')).toBe(true);
      }, 60_000);
    }
  }
});
