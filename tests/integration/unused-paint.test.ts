// A picture used as a shape's fill (a tiling pattern) or as a soft mask set with `gs`. When the
// mark covers the shape, MuPDF removes the shape but leaves `/P1 scn` or `/G1 gs` behind; the
// picture then stayed in the "Verified" file, unused but recoverable. It must be gone.
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import * as mupdf from 'mupdf';
import { openSession, marksFrom, run, failures } from './harness';

type Res = Record<string, unknown>;
const picture = (doc: mupdf.PDFDocument) => doc.addRawStream(crypto.randomBytes(100 * 60 * 3), { Type: 'XObject', Subtype: 'Image', Width: 100, Height: 60, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
const form = (doc: mupdf.PDFDocument, content: string, res: Res, extra: Res = {}) => doc.addStream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Resources: res, ...extra });
const pattern = (doc: mupdf.PDFDocument) => doc.addStream('q 100 0 0 60 0 0 cm /I Do Q', {
  Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 100, 60], XStep: 100, YStep: 60, Matrix: [1, 0, 0, 1, 150, 532], Resources: { XObject: { I: picture(doc) } },
});
const softMask = (doc: mupdf.PDFDocument) => ({ SMask: { Type: 'Mask', S: 'Luminosity', G: form(doc, 'q 80 0 0 40 160 540 cm /I Do Q', { XObject: { I: picture(doc) } }, { Group: { S: 'Transparency', CS: 'DeviceGray' } }) } });

const cases: Record<string, (doc: mupdf.PDFDocument) => { res: Res; content: string }> = {
  'picture fill': (d) => ({ res: { Pattern: { P1: pattern(d) } }, content: 'q /Pattern cs /P1 scn 160 540 80 40 re f Q' }),
  'picture fill inside a form': (d) => ({ res: { XObject: { X1: form(d, 'q /Pattern cs /P1 scn 160 540 80 40 re f Q', { Pattern: { P1: pattern(d) } }) } }, content: '/X1 Do' }),
  'soft mask on a shape': (d) => ({ res: { ExtGState: { G1: softMask(d) } }, content: 'q /G1 gs 1 0 0 rg 160 540 80 40 re f Q' }),
  'soft mask on a picture': (d) => ({ res: { ExtGState: { G1: softMask(d) }, XObject: { I8: picture(d) } }, content: 'q /G1 gs 80 0 0 40 160 540 cm /I8 Do Q' }),
};

const imagesIn = (bytes: Uint8Array) => {
  const doc = new mupdf.PDFDocument(bytes.slice());
  let n = 0;
  for (let i = 1; i < doc.countObjects(); i++) if (String(doc.newIndirect(i).get('Subtype')) === '/Image') n++;
  return n;
};

describe('a covered shape painted with a picture', () => {
  for (const [name, build] of Object.entries(cases)) {
    it(`${name}: no picture is left in the file`, async () => {
      const doc = new mupdf.PDFDocument();
      const { res, content } = build(doc);
      const font = doc.addSimpleFont(new mupdf.Font('Helvetica'));
      doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, { Font: { F1: font }, ...res }, `${content}\nBT /F1 12 Tf 72 700 Td (ordinary) Tj ET`));
      const s = await openSession(doc.saveToBuffer('compress').asUint8Array().slice());
      expect(imagesIn(s.working)).toBeGreaterThan(0);
      const r = await run(s, await marksFrom(s, [{ area: { x0: 150, y0: 200, x1: 250, y1: 260 } }]));
      expect(failures(r.gate)).toBe('');
      expect(imagesIn(r.output)).toBe(0);
    });
  }
});
