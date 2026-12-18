// Check E fast path (samepage.ts): a page is skipped only when proven to draw the same.
// Every way an unmarked page can be changed must be caught, and every page reported unchanged
// must render byte-for-byte the same as before.
import { describe, expect, test } from 'vitest';
import crypto from 'node:crypto';
import * as mupdf from 'mupdf';
import { unchangedPages } from '../../src/engines/mupdf/samepage';
import { renderPage } from '../../src/engines/mupdf/util';

/** A 4-page file: shared font, an image per page, a form XObject, inherited MediaBox/Rotate/Resources on page 4. */
function build(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  const gs = doc.addObject({ Type: 'ExtGState', ca: 1 });
  for (let p = 0; p < 3; p++) {
    const img = doc.addRawStream(crypto.randomBytes(40 * 30 * 3), { Type: 'XObject', Subtype: 'Image', Width: 40, Height: 30, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
    const form = doc.addStream('0 0 1 rg 0 0 20 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] });
    const res = doc.addObject({ Font: { F1: font }, XObject: { Im1: img, Fx: form }, ExtGState: { G1: gs } });
    const content = `/G1 gs q 200 0 0 150 50 500 cm /Im1 Do Q q 1 0 0 1 300 300 cm /Fx Do Q BT /F1 14 Tf 72 760 Td (Page ${p + 1} words here) Tj ET`;
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, res, content));
  }
  // Page 4 inherits Resources, MediaBox and Rotate from the page tree root.
  doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, {}, 'BT /F1 14 Tf 72 700 Td (Inherited page) Tj ET'));
  const tree = doc.getTrailer().get('Root').get('Pages');
  tree.put('Resources', doc.addObject({ Font: { F1: font } }));
  tree.put('MediaBox', [0, 0, 595, 842]);
  tree.put('Rotate', 0);
  const p4 = doc.findPage(3);
  p4.delete('Resources'); p4.delete('MediaBox'); p4.delete('Rotate');
  return doc.saveToBuffer('compress').asUint8Array().slice();
}

const BASE = build();
const open = (b: Uint8Array) => new mupdf.PDFDocument(b.slice());

/** Copy of BASE with `edit` applied, saved and reopened as the "output". */
function variant(edit: (d: mupdf.PDFDocument) => void): Uint8Array {
  const d = open(BASE);
  edit(d);
  return d.saveToBuffer('compress').asUint8Array().slice();
}

function check(out: Uint8Array): boolean[] {
  const a = open(BASE), b = open(out);
  const same = unchangedPages(a, b);
  // Soundness: every page proven the same renders identically.
  for (let i = 0; i < same.length; i++) {
    if (!same[i]) continue;
    const ra = renderPage(a, i, 1), rb = renderPage(b, i, 1);
    expect(Buffer.compare(Buffer.from(ra.data), Buffer.from(rb.data)), `page ${i + 1} renders differ but was skipped`).toBe(0);
  }
  return same;
}

describe('unchangedPages', () => {
  test('an unchanged re-save: every page proven the same', () => {
    expect(check(variant(() => {}))).toEqual([true, true, true, true]);
  });

  test('page 4 really inherits (the fixture tests inheritance)', () => {
    const p4 = open(BASE).findPage(3);
    expect(p4.get('Resources').isNull()).toBe(true);
    expect(p4.get('MediaBox').isNull()).toBe(true);
    expect(p4.getInheritable('MediaBox').isArray()).toBe(true);
  });

  const cases: [string, (d: mupdf.PDFDocument) => void, boolean[]][] = [
    ['content stream of page 2', (d) => d.findPage(1).get('Contents').writeStream('BT /F1 14 Tf 72 760 Td (Changed) Tj ET'), [true, false, true, true]],
    ['page 2\'s content, same length', (d) => {
      const c = d.findPage(1).get('Contents');
      const t = new TextDecoder('latin1').decode(c.readStream().asUint8Array()).replace('words', 'wordz');
      c.writeStream(t);
    }, [true, false, true, true]],
    ['one byte of page 2\'s image', (d) => {
      const img = d.findPage(1).get('Resources', 'XObject', 'Im1');
      const raw = img.readRawStream().asUint8Array().slice(); raw[17] ^= 0xff;
      img.writeRawStream(raw);
    }, [true, false, true, true]],
    ['an image dictionary entry', (d) => d.findPage(2).get('Resources', 'XObject', 'Im1').put('Interpolate', true), [true, true, false, true]],
    ['a form XObject on page 1', (d) => d.findPage(0).get('Resources', 'XObject', 'Fx').writeStream('1 0 0 rg 0 0 20 20 re f'), [false, true, true, true]],
    ['the shared font (all pages)', (d) => d.findPage(0).get('Resources', 'Font', 'F1').put('BaseFont', d.newName('Courier')), [false, false, false, false]],
    ['the shared graphics state (pages 1–3)', (d) => d.findPage(0).get('Resources', 'ExtGState', 'G1').put('ca', 0.5), [false, false, false, true]],
    ['inherited MediaBox (page 4)', (d) => d.getTrailer().get('Root', 'Pages').put('MediaBox', [0, 0, 500, 800]), [true, true, true, false]],
    ['inherited Rotate (page 4)', (d) => d.getTrailer().get('Root', 'Pages').put('Rotate', 90), [true, true, true, false]],
    ['inherited Resources (page 4)', (d) => d.getTrailer().get('Root', 'Pages', 'Resources').put('ExtGState', d.newDictionary()), [true, true, true, false]],
    ['own MediaBox of page 3', (d) => d.findPage(2).put('MediaBox', [0, 0, 595, 800]), [true, true, false, true]],
    ['CropBox added to page 1', (d) => d.findPage(0).put('CropBox', [10, 10, 500, 800]), [false, true, true, true]],
    ['UserUnit on page 2', (d) => d.findPage(1).put('UserUnit', 2), [true, false, true, true]],
    ['transparency Group on page 2', (d) => d.findPage(1).put('Group', d.newDictionary()), [true, false, true, true]],
    ['a resource renamed on page 1', (d) => { const x = d.findPage(0).get('Resources', 'XObject'); x.put('Im9', x.get('Im1')); x.delete('Im1'); }, [false, true, true, true]],
    ['optional content added (all pages)', (d) => d.getTrailer().get('Root').put('OCProperties', d.newDictionary()), [false, false, false, false]],
    ['output intent added (all pages)', (d) => d.getTrailer().get('Root').put('OutputIntents', d.newArray()), [false, false, false, false]],
    ['an annotation (not drawn by Check E)', (d) => d.findPage(1).put('Annots', d.newArray()), [true, true, true, true]],
    ['page metadata (not drawn)', (d) => d.findPage(2).put('Metadata', d.addStream('x', {})), [true, true, true, true]],
  ];
  for (const [what, edit, expected] of cases) {
    test(`changed: ${what}`, () => {
      expect(check(variant(edit))).toEqual(expected);
    });
  }

  test('a different page count: nothing proven', () => {
    expect(check(variant((d) => d.deletePage(3)))).toEqual([false, false, false, false]);
  });
});
