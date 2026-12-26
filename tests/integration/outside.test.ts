// Content outside the visible page area stays in normal mode; opening reports it (LETHE-8).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import crypto from 'node:crypto';
import * as mupdf from 'mupdf';
import { FIXTURES, openSession, marksFrom, run, failures, secretCounts } from './harness';
import { PASSWORD, SECRET } from '../fixtures-src/constants.mjs';

const CROP = [0, 100, 612, 792];
const line = (x: number, y: number, s: string) => `BT /F1 12 Tf ${x} ${y} Td (${s}) Tj ET`;

function build(content: string, page: Record<string, unknown> = {}, pages = 1): Uint8Array {
  const d = new mupdf.PDFDocument();
  const F1 = d.addSimpleFont(new mupdf.Font('Helvetica'));
  const I = d.addRawStream(crypto.randomBytes(300), { Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
  for (let i = 0; i < pages; i++) {
    const p = d.addPage([0, 0, 612, 792], 0, { Font: { F1 }, XObject: { I } }, `${line(72, 700, 'ordinary')}\n${content}`);
    for (const [k, v] of Object.entries(page)) p.put(k, v);
    d.insertPage(-1, p);
  }
  return d.saveToBuffer('compress').asUint8Array().slice();
}
const outside = async (content: string, page = {}, pages = 1) => (await openSession(build(content, page, pages))).info.outsidePages;

describe('content outside the visible page area', () => {
  it('counts pages with text, invisible text, a picture or a drawing there', async () => {
    expect(await outside(line(72, 50, 'cropped away'), { CropBox: CROP }, 3)).toBe(3);
    expect(await outside(line(72, 50, 'cropped away'), { CropBox: CROP, Rotate: 90 })).toBe(1);
    expect(await outside(line(700, 400, 'off the page'))).toBe(1);
    expect(await outside(`3 Tr ${line(72, 50, 'cropped away')}`, { CropBox: CROP })).toBe(1);
    expect(await outside('q 400 0 0 400 72 20 cm /I Do Q', { CropBox: CROP })).toBe(1);
    expect(await outside('72 50 m 90 90 120 10 150 50 c S', { CropBox: CROP })).toBe(1);
  });
  it('ignores what is ordinary: visible content, print bleed, backgrounds and crop marks', async () => {
    expect(await outside('')).toBe(0);
    expect(await outside(line(72, 150, 'visible'), { CropBox: CROP })).toBe(0);
    expect(await outside('q 629 0 0 809 -8.5 -8.5 cm /I Do Q')).toBe(0);
    expect(await outside('0.9 g -50 -50 800 900 re f 0 g -20 0 m -5 0 l S')).toBe(0);
  });
  it('says so because a normal-mode result keeps it, while Maximum mode removes it', async () => {
    const s = await openSession(build(line(72, 50, SECRET), { CropBox: CROP }));
    const marks = await marksFrom(s, [{ find: 'ordinary' }]);
    const normal = await run(s, marks);
    expect(failures(normal.gate)).toBe('');
    expect((await secretCounts(s, normal.output, SECRET)).decompressed).toBeGreaterThan(0);
    const max = await run(s, marks, { mode: 'maximum' });
    expect(failures(max.gate)).toBe('');
    expect((await secretCounts(s, max.output, SECRET)).decompressed).toBe(0);
  });
  it('reports none of the ordinary fixtures', async () => {
    const found: string[] = [];
    for (const f of fs.readdirSync(FIXTURES).filter((x) => x.endsWith('.pdf')).sort()) {
      if ((await openSession(f, PASSWORD)).info.outsidePages) found.push(f);
    }
    expect(found).toEqual([]);
  });
});
