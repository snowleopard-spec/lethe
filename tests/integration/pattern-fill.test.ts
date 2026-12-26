// Text or a picture inside a pattern fill (LETHE-7). Redaction does not edit patterns and no
// engine extracts their text, so a shape reaching beyond the box kept it, "Verified".
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import * as mupdf from 'mupdf';
import { openSession, marksFrom, run, failures, type MarkSpec } from './harness';

type Res = Record<string, unknown>;
type Build = (d: mupdf.PDFDocument, font: mupdf.PDFObject) => { res: Res; content: string };
const picture = (d: mupdf.PDFDocument) => d.addRawStream(crypto.randomBytes(100 * 60 * 3), { Type: 'XObject', Subtype: 'Image', Width: 100, Height: 60, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
const cell = (d: mupdf.PDFDocument, content: string, Resources: Res, w = 100, h = 60, at = [150, 532], extra: Res = {}) =>
  d.addStream(content, { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, w, h], XStep: w, YStep: h, Matrix: [1, 0, 0, 1, ...at], Resources, ...extra });
const form = (d: mupdf.PDFDocument, content: string, Resources: Res, extra: Res = {}) => d.addStream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Resources, ...extra });
const TEXT = 'BT /F1 12 Tf 10 20 Td (SECRET-7Q4X) Tj ET';
/** Page space; user space x 150–250, y 532–592. */
const BOX: MarkSpec = { area: { x0: 150, y0: 200, x1: 250, y1: 260 } };
const FILL = '/Pattern cs /P1 scn 140 522 120 80 re f';

async function redacted(build: Build, spec: MarkSpec = BOX, page: Res = {}, mode: 'normal' | 'maximum' = 'normal') {
  const d = new mupdf.PDFDocument();
  const font = d.addSimpleFont(new mupdf.Font('Helvetica'));
  const { res, content } = build(d, font);
  const p = d.addPage([0, 0, 612, 792], 0, { Font: { F1: font }, ...res }, `q ${content} Q\nBT /F1 12 Tf 155 560 Td (ordinary) Tj ET`);
  for (const [k, v] of Object.entries(page)) p.put(k, v);
  d.insertPage(-1, p);
  const s = await openSession(d.saveToBuffer('compress').asUint8Array().slice());
  const r = await run(s, await marksFrom(s, [spec]), { mode });
  const raw = Buffer.from(new mupdf.PDFDocument(r.output.slice()).saveToBuffer('decompress').asUint8Array().slice()).toString('latin1');
  return { failures: failures(r.gate), secret: raw.includes('SECRET-7Q4X') };
}

describe('a pattern fill with content that reaches beyond the box fails check B', () => {
  const cases: Record<string, Build> = {
    'text, repeated cells': (d, F1) => ({ res: { Pattern: { P1: cell(d, TEXT, { Font: { F1 } }) } }, content: FILL }),
    'text, a single cell': (d, F1) => ({ res: { Pattern: { P1: cell(d, TEXT, { Font: { F1 } }, 200, 100, [120, 520]) } }, content: '/Pattern cs /P1 scn 120 520 200 100 re f' }),
    'text in a stencil (uncoloured) pattern': (d, F1) => ({ res: { ColorSpace: { C: ['Pattern', 'DeviceRGB'] }, Pattern: { P1: cell(d, TEXT, { Font: { F1 } }, 100, 60, [150, 532], { PaintType: 2 }) } }, content: '/C cs 1 0 0 /P1 scn 140 522 120 80 re f' }),
    'text in a form inside the pattern': (d, F1) => ({ res: { Pattern: { P1: cell(d, '/X Do', { XObject: { X: form(d, TEXT, { Font: { F1 } }) } }) } }, content: FILL }),
    'text in a pattern inside the pattern': (d, F1) => ({ res: { Pattern: { P1: cell(d, '/Pattern cs /P2 scn 0 0 100 60 re f', { Pattern: { P2: cell(d, TEXT, { Font: { F1 } }, 100, 60, [0, 0]) } }) } }, content: FILL }),
    'filled from a form': (d, F1) => ({ res: { XObject: { X: form(d, FILL, { Pattern: { P1: cell(d, TEXT, { Font: { F1 } }) } }) } }, content: '/X Do' }),
    'stroked, not filled': (d, F1) => ({ res: { Pattern: { P1: cell(d, TEXT, { Font: { F1 } }) } }, content: '/Pattern CS /P1 SCN 30 w 140 560 m 400 560 l S' }),
    'after a soft mask': (d, F1) => ({
      res: { Pattern: { P1: cell(d, TEXT, { Font: { F1 } }) }, ExtGState: { G: { SMask: { Type: 'Mask', S: 'Luminosity', G: form(d, '1 g 0 0 612 792 re f', {}, { Group: { S: 'Transparency', CS: 'DeviceGray' } }) } } } },
      content: `/G gs ${FILL}`,
    }),
    'a picture, marked in a later cell': (d) => ({ res: { Pattern: { P1: cell(d, 'q 50 0 0 50 0 0 cm /I Do Q', { XObject: { I: picture(d) } }, 50, 50, [0, 0]) } }, content: '/Pattern cs /P1 scn 20 400 500 300 re f' }),
    'an inline picture': (d) => ({ res: { Pattern: { P1: cell(d, 'q 100 0 0 60 0 0 cm BI /W 2 /H 1 /BPC 8 /CS /G /F /AHx ID 10f0> EI Q', {}) } }, content: FILL }),
  };
  for (const [name, build] of Object.entries(cases)) {
    it(name, async () => {
      expect((await redacted(build)).failures).toContain('Page 1: a patterned fill with text or a picture extends beyond your box.');
    });
  }
  it('under a text mark, with advice that fits', async () => {
    const r = await redacted(cases['text, repeated cells'], { find: 'ordinary' });
    expect(r.failures).toContain('Page 1: a patterned fill with text or a picture behind the marked text remains.');
  });
  it('on a rotated page', async () => {
    // The box in page space for /Rotate 90: x = user y, y = user x.
    const r = await redacted(cases['text, repeated cells'], { area: { x0: 532, y0: 150, x1: 592, y1: 250 } }, { Rotate: 90 });
    expect(r.failures).toContain('a patterned fill');
  });
});

describe('what still passes', () => {
  const text: Build = (d, F1) => ({ res: { Pattern: { P1: cell(d, TEXT, { Font: { F1 } }) } }, content: FILL });
  it('a box covering the whole shape: the pattern and its text are gone', async () => {
    expect(await redacted(text, { area: { x0: 135, y0: 185, x1: 265, y1: 275 } })).toEqual({ failures: '', secret: false });
  });
  it('Maximum mode', async () => {
    expect(await redacted(text, BOX, {}, 'maximum')).toEqual({ failures: '', secret: false });
  });
  it('a box beside the shape, even inside the pattern cell', async () => {
    const single: Build = (d, F1) => ({ res: { Pattern: { P1: cell(d, TEXT, { Font: { F1 } }, 300, 200, [120, 450]) } }, content: '/Pattern cs /P1 scn 260 460 100 100 re f' });
    expect((await redacted(single)).failures).toBe('');
    expect((await redacted(text, { area: { x0: 265, y0: 200, x1: 300, y1: 260 } })).failures).toBe(''); // 5 pt away
    expect((await redacted(text, { area: { x0: 400, y0: 200, x1: 480, y1: 260 } })).failures).toBe('');
  });
  it('a plain hatch of lines, and a gradient', async () => {
    expect((await redacted((d) => ({ res: { Pattern: { P1: cell(d, '0 5 m 10 5 l S', {}, 10, 10, [0, 0]) } }, content: FILL }))).failures).toBe('');
    expect((await redacted((d) => ({
      res: { Pattern: { P1: d.addObject({ PatternType: 2, Shading: { ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [140, 0, 260, 0], Function: { FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1 } } }) } },
      content: FILL,
    }))).failures).toBe('');
  });
});
