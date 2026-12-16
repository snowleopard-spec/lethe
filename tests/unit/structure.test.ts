// Check C rule 3 (allowlist walk + unreachable objects), on synthetic files built with MuPDF.
// Each "passes" case failed with "unreachable leftover object" before the data-key walk fix.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { mupdf, save } from '../../src/engines/mupdf/util';
import { checkStructure } from '../../src/engines/mupdf/structure';

const TTF = fs.readFileSync(path.resolve('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'));
const OPTS = 'garbage=4,compress,encrypt=none';

/** A one-page document; `build` adds resources and returns them with the page content. */
function file(build: (doc: mupdf.PDFDocument) => { res: Record<string, unknown>; content: string }): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const { res, content } = build(doc);
  doc.insertPage(-1, doc.addPage([0, 0, 300, 300], 0, res, content));
  doc.getTrailer().get('Root').delete('Info'); // artefact of a brand-new MuPDF document, not under test
  return save(doc, OPTS);
}
const messages = (bytes: Uint8Array) => checkStructure(bytes, { maximum: false, needles: [] }).map((d) => d.message);

function simpleFont(doc: mupdf.PDFDocument, indirectWidths: boolean) {
  const font = doc.addSimpleFont(new mupdf.Font('Times-Roman'));
  const f = font.resolve();
  f.put('FirstChar', 32);
  f.put('LastChar', 34);
  const w = doc.newArray();
  [250, 333, 408].forEach((x) => w.push(x));
  f.put('Widths', indirectWidths ? doc.addObject(w) : w);
  return font;
}

describe('structure walk: indirect data and typed sub-dictionaries', () => {
  it('simple font, direct /Widths: passes', () => {
    expect(messages(file((doc) => ({ res: { Font: { F1: simpleFont(doc, false) } }, content: 'BT /F1 12 Tf 20 200 Td ( !) Tj ET' })))).toEqual([]);
  });

  it('simple font, indirect /Widths: passes', () => {
    expect(messages(file((doc) => ({ res: { Font: { F1: simpleFont(doc, true) } }, content: 'BT /F1 12 Tf 20 200 Td ( !) Tj ET' })))).toEqual([]);
  });

  it('CID font as MuPDF addFont() writes it (indirect /W): passes', () => {
    const bytes = file((doc) => {
      const font = new mupdf.Font('Sans', TTF);
      const gids = [...'Hi'].map((c) => font.encodeCharacter(c).toString(16).padStart(4, '0')).join('');
      return { res: { Font: { F1: doc.addFont(font) } }, content: `BT /F1 12 Tf 20 200 Td <${gids}> Tj ET` };
    });
    expect(messages(bytes)).toEqual([]);
  });

  it('indirect /Length and /Producer: pass', () => {
    const doc = new mupdf.PDFDocument();
    doc.insertPage(-1, doc.addPage([0, 0, 300, 300], 0, {}, '0 0 m 10 10 l S'));
    doc.getTrailer().get('Root').delete('Info');
    doc.getTrailer().put('Info', doc.addObject({ Producer: doc.addObject(doc.newString('test')) }));
    expect(messages(save(doc, OPTS))).toEqual([]);
  });

  it('DeviceN colour space with indirect /Process and /MixingHints parts: passes', () => {
    const bytes = file((doc) => {
      const tint = doc.addObject({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [1, 0, 0, 0], N: 1 });
      const attrs = {
        Subtype: 'DeviceN',
        Process: doc.addObject({ ColorSpace: doc.addObject(doc.newName('DeviceCMYK')), Components: ['Cyan', 'Magenta', 'Yellow', 'Black'] }),
        MixingHints: { Solidities: { Cyan: 0 }, PrintingOrder: ['Cyan'], DotGain: { Cyan: doc.addObject({ FunctionType: 2, Domain: [0, 1], C0: [0], C1: [1], N: 1 }) } },
      };
      const cs = doc.addObject([doc.newName('DeviceN'), [doc.newName('Cyan')], doc.newName('DeviceCMYK'), tint, attrs]);
      return { res: { ColorSpace: { CS1: cs } }, content: '/CS1 cs 1 scn 10 10 100 100 re f' };
    });
    expect(messages(bytes)).toEqual([]);
  });

  it('font descriptor /Style with /Panose: passes', () => {
    const bytes = file((doc) => {
      const font = new mupdf.Font('Sans', TTF);
      const f = doc.addFont(font);
      const desc = f.resolve().get('DescendantFonts').resolve().get(0).resolve().get('FontDescriptor').resolve();
      desc.put('Style', doc.addObject({ Panose: doc.newByteString([0, 0, 2, 11, 6, 4, 2, 2, 2, 2, 2, 4]) }));
      return { res: { Font: { F1: f } }, content: `BT /F1 12 Tf 20 200 Td <${font.encodeCharacter('H').toString(16).padStart(4, '0')}> Tj ET` };
    });
    expect(messages(bytes)).toEqual([]);
  });
});

describe('structure walk: must still fail', () => {
  it('a genuine orphan object fails as unreachable', () => {
    const doc = new mupdf.PDFDocument();
    doc.insertPage(-1, doc.addPage([0, 0, 300, 300], 0, {}, '0 0 m 10 10 l S'));
    doc.getTrailer().get('Root').delete('Info');
    const orphan = doc.addObject([1, 2, 3]);
    doc.getTrailer().put('Orphan', orphan); // keep it through garbage collection …
    const bytes = save(doc, OPTS);
    const d = new mupdf.PDFDocument(bytes);
    d.getTrailer().delete('Orphan'); // … then drop the only reference without collecting
    const out = checkStructure(save(d, 'compress,encrypt=none'), { maximum: false, needles: [] }).map((x) => x.message);
    expect(out.some((m) => /unreachable leftover object/.test(m))).toBe(true);
  });

  it('a dictionary under a data key (/Widths) fails', () => {
    const bytes = file((doc) => {
      const font = doc.addSimpleFont(new mupdf.Font('Times-Roman'));
      font.resolve().put('Widths', doc.addObject({ Hidden: doc.newString('SECRET') }));
      return { res: { Font: { F1: font } }, content: 'BT /F1 12 Tf 20 200 Td (H) Tj ET' };
    });
    expect(messages(bytes).some((m) => m.includes('dictionary or stream under a data key'))).toBe(true);
  });

  it('a stream nested in an array under a data key fails', () => {
    const bytes = file((doc) => {
      const font = doc.addSimpleFont(new mupdf.Font('Times-Roman'));
      font.resolve().put('FontBBox', [0, 0, doc.addStream('hidden payload', {}), 0]);
      return { res: { Font: { F1: font } }, content: 'BT /F1 12 Tf 20 200 Td (H) Tj ET' };
    });
    expect(messages(bytes).some((m) => m.includes('dictionary or stream under a data key'))).toBe(true);
  });

  it('an unknown key in the DeviceN /Process dictionary fails', () => {
    const bytes = file((doc) => {
      const tint = { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [1, 0, 0, 0], N: 1 };
      const cs = doc.addObject([doc.newName('DeviceN'), [doc.newName('Cyan')], doc.newName('DeviceCMYK'), tint, { Subtype: 'DeviceN', Process: { ColorSpace: doc.newName('DeviceCMYK'), Note: doc.newString('x') } }]);
      return { res: { ColorSpace: { CS1: cs } }, content: '/CS1 cs 1 scn 10 10 100 100 re f' };
    });
    expect(messages(bytes).some((m) => m.includes('unexpected key /Note'))).toBe(true);
  });
});
