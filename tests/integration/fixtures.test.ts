// §10.1: every fixture, redacted and gated, in normal and Maximum mode.
import { describe, it, expect } from 'vitest';
import * as mupdf from 'mupdf';
import { openSession, marksFrom, run, secretCounts, failures, type MarkSpec } from './harness';
import { SECRET, IMG_SECRET_RECT, SIG, PASSWORD } from '../fixtures-src/constants.mjs';
import type { Mode } from '../../src/model/types';

type Case = {
  file: string;
  marks: MarkSpec[];
  password?: string;
  /** Expected count of the secret left in the output (default 0). */
  remaining?: number;
  extra?: (out: Uint8Array) => void;
};

const DECOY = 'Decoy-Name';
const img = IMG_SECRET_RECT;

const CASES: Case[] = [
  { file: '01-plain.pdf', marks: [{ find: SECRET }] },
  { file: '02-embedded-subset.pdf', marks: [{ find: SECRET }] },
  // 03 is special-cased below (coverage rule).
  { file: '04-split-operators.pdf', marks: [{ find: SECRET }] },
  { file: '05-ligatures.pdf', marks: [{ find: 'SECRET-fi7Q4Xflow' }] },
  { file: '06-rotated.pdf', marks: [{ find: SECRET }] },
  { file: '07-cropped.pdf', marks: [{ find: SECRET }] },
  { file: '08-white-text.pdf', marks: [{ find: SECRET }] },
  { file: '09-text-under-image.pdf', marks: [{ area: { x0: 64, y0: 650, x1: 188, y1: 684 }, space: 'user' }] },
  { file: '10-scan-ocr.pdf', marks: [{ findArea: SECRET, pad: 4 }] },
  { file: '11-secret-in-image.pdf', marks: [{ area: { x0: img.x - 2, y0: img.y - 2, x1: img.x + img.w + 2, y1: img.y + img.h + 2 }, space: 'user' }] },
  { file: '12-form-field.pdf', marks: [{ find: SECRET }] },
  { file: '13-comment.pdf', marks: [{ find: DECOY }] },
  { file: '14-metadata.pdf', marks: [{ find: SECRET }] },
  { file: '15-bookmark.pdf', marks: [{ find: DECOY }] },
  { file: '16-attachment.pdf', marks: [{ find: DECOY }] },
  { file: '17-thumbnail.pdf', marks: [{ find: SECRET }] },
  { file: '18-jpeg-exif.pdf', marks: [{ find: DECOY }] },
  { file: '19-hidden-layer.pdf', marks: [{ find: DECOY }] },
  { file: '20-incremental.pdf', marks: [{ find: DECOY }] },
  { file: '21-partial-glyph.pdf', marks: [{ findArea: SECRET, pad: 1, trimRight: 4 }] },
  { file: '22-duplicate.pdf', marks: [{ find: SECRET, which: [0] }], remaining: 1 },
  { file: '23-tight-lines.pdf', marks: [{ find: SECRET }] },
  // MuPDF's 'fully covered' uses stroke bounds with miter expansion, so the enlarged box needs margin.
  { file: '24-vector-signature.pdf', marks: [{ area: { x0: SIG.x - 30, y0: SIG.y - 50, x1: SIG.x + 170, y1: SIG.y + 70 }, space: 'user' }], extra: (out) => expect(curvesInFile(out)).toBe(0) },
  { file: '25-background-rules.pdf', marks: [{ find: SECRET }] },
  { file: '26-encrypted.pdf', marks: [{ find: SECRET }], password: PASSWORD },
  { file: '27-font-only-secret.pdf', marks: [{ find: SECRET }], extra: (out) => expect(fontNames(out)).not.toContain('Courier') },
  { file: '28-indirect-widths.pdf', marks: [{ find: SECRET }] },
  { file: '29-cid-font.pdf', marks: [{ find: SECRET }] },
  { file: '30-devicen-process.pdf', marks: [{ find: SECRET }] },
  { file: '31-tj-kerning.pdf', marks: [{ find: SECRET }] },
  { file: '32-tj-scaled.pdf', marks: [{ find: SECRET }] },
  { file: '34-a4-edges.pdf', marks: [{ find: SECRET }] },
  { file: '33-tj-cid.pdf', marks: [{ find: 'MIDDLE' }], extra: (out) => { const t = textIn(out); expect(t).not.toContain('MIDDLE'); expect(t).toContain('right part that must not move'); } },
];

export function textIn(bytes: Uint8Array): string {
  const d = new mupdf.PDFDocument(bytes.slice());
  let s = '';
  for (let i = 0; i < d.countPages(); i++) s += d.loadPage(i).toStructuredText('').asText();
  return s;
}

export function curvesInFile(bytes: Uint8Array): number {
  const d = new mupdf.PDFDocument(bytes.slice());
  let curves = 0;
  for (let i = 0; i < d.countPages(); i++) {
    const dev = new mupdf.Device({
      fillPath(p: mupdf.Path) { p.walk({ curveTo() { curves++; } }); },
      strokePath(p: mupdf.Path) { p.walk({ curveTo() { curves++; } }); },
    });
    d.loadPage(i).runPageContents(dev, mupdf.Matrix.identity);
    dev.close();
  }
  return curves;
}

export function fontNames(bytes: Uint8Array): string[] {
  const d = new mupdf.PDFDocument(bytes.slice());
  const names: string[] = [];
  for (let n = 1; n < d.countObjects(); n++) {
    const o = d.newIndirect(n).resolve();
    if (o.isDictionary() && o.get('Type').isName() && o.get('Type').asName() === 'Font') names.push(o.get('BaseFont').isName() ? o.get('BaseFont').asName() : '?');
  }
  return names;
}

async function check(c: Case, mode: Mode) {
  const s = await openSession(c.file, c.password);
  const marks = await marksFrom(s, c.marks);
  const r = await run(s, marks, { mode });
  expect(failures(r.gate), `${c.file} ${mode}`).toBe('');
  expect(r.gate.passed).toBe(true);
  const counts = await secretCounts(s, r.output, SECRET);
  const left = mode === 'maximum' ? 0 : (c.remaining ?? 0);
  expect(counts, `${c.file} ${mode} secret counts`).toMatchObject({ mupdf: left, pdfjs: left, pdfium: left, raw: 0 });
  if (!c.remaining) expect(counts.decompressed).toBe(0);
  if (mode === 'normal') c.extra?.(r.output);
  return r;
}

describe('fixtures, normal mode', () => {
  for (const c of CASES) it(c.file, () => check(c, 'normal'));

  it('03-no-tounicode.pdf: text mark cannot be verified; area mark passes', async () => {
    const s = await openSession('03-no-tounicode.pdf');
    const textRun = await run(s, await marksFrom(s, [{ line: 1, as: 'text' }]));
    const a = textRun.gate.checks.find((x) => x.id === 'A')!;
    expect(a.passed).toBe(false);
    expect(a.details.some((d) => d.message.startsWith('could not independently verify'))).toBe(true);

    const s2 = await openSession('03-no-tounicode.pdf');
    const r = await run(s2, await marksFrom(s2, [{ line: 1, as: 'area' }]));
    expect(failures(r.gate)).toBe('');
    expect((await secretCounts(s2, r.output, SECRET)).raw).toBe(0);
  });

  it('24-vector-signature.pdf: box too small fails B3', async () => {
    const s = await openSession('24-vector-signature.pdf');
    const r = await run(s, await marksFrom(s, [{ area: { x0: SIG.x, y0: SIG.y - 5, x1: SIG.x + 60, y1: SIG.y + 25 }, space: 'user' }]));
    const b = r.gate.checks.find((x) => x.id === 'B')!;
    expect(r.gate.passed).toBe(false);
    expect(b.details.some((d) => d.message.includes('extends beyond your box'))).toBe(true);
  });

  it('12-form-field.pdf: verified by at least 2 engines', async () => {
    const s = await openSession('12-form-field.pdf');
    const marks = await marksFrom(s, [{ find: SECRET }]);
    const r = await run(s, marks);
    expect(r.gate.perMarkCoverage[marks[0].id].length).toBeGreaterThanOrEqual(2);
  });
});

describe('fixtures, Maximum mode', () => {
  for (const c of CASES) it(c.file, () => check(c, 'maximum'));
  it('03-no-tounicode.pdf (area mark)', () => check({ file: '03-no-tounicode.pdf', marks: [{ line: 1, as: 'area' }] }, 'maximum'));
  it('24-vector-signature.pdf with the small box', () =>
    check({ file: '24-vector-signature.pdf', marks: [{ area: { x0: SIG.x, y0: SIG.y - 5, x1: SIG.x + 60, y1: SIG.y + 25 }, space: 'user' }] }, 'maximum'));
});
