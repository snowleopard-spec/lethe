// SPEC_C C2: prepared counting must equal the old per-call counting (differential test).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { mupdf, pageChars, mappedFromChars } from '../../src/engines/mupdf/util';
import {
  normalise, normaliseMapped, haystackVariants, needleVariants, findAll,
  preparePage, prepareTexts, countPrepared, matchSourcesPrepared, countInPages, matchSources, countInTexts,
  type Mapped, type CountResult,
} from '../../src/model/normalise';

// ---- reference: the functions as they were before SPEC_C C2 ----
function oldCountInPages(pages: Mapped[], needle: string): CountResult {
  const needles = needleVariants(needle);
  const totals = [0, 0, 0, 0];
  for (const page of pages) {
    const hv = haystackVariants(page);
    for (let v = 0; v < 4; v++) totals[v] += findAll(hv[v].text, needles[v]).length;
  }
  let best = 0;
  for (let v = 1; v < 4; v++) if (totals[v] > totals[best]) best = v;
  return { count: totals[best], variant: best };
}
function oldMatchSources(page: Mapped, needle: string, variant: number): number[][] {
  const hv = haystackVariants(page)[variant];
  const nv = needleVariants(needle)[variant];
  return findAll(hv.text, nv).map((start) => {
    const s = new Set<number>();
    for (let i = start; i < start + nv.length; i++) s.add(hv.map[i]);
    return [...s];
  });
}
const oldCountInTexts = (pages: string[], needle: string) => oldCountInPages(pages.map((p) => normaliseMapped(p)), needle).count;

// ---- inputs ----
const FIX = path.resolve('tests/fixtures');
/** Every fixture's pages, as MuPDF's mapped text (the encrypted one is skipped). */
function fixturePages(): Array<{ file: string; pages: Mapped[] }> {
  const out: Array<{ file: string; pages: Mapped[] }> = [];
  for (const f of fs.readdirSync(FIX).filter((x) => x.endsWith('.pdf')).sort()) {
    const doc = new mupdf.PDFDocument(new Uint8Array(fs.readFileSync(path.join(FIX, f))));
    if (doc.needsPassword()) { doc.destroy?.(); continue; }
    const pages: Mapped[] = [];
    for (let i = 0; i < doc.countPages(); i++) pages.push(mappedFromChars(pageChars(doc, i)));
    doc.destroy?.();
    out.push({ file: f, pages });
  }
  return out;
}

/** Needles covering all four variants: words, phrases, hyphen-joined and space-stripped forms. */
function needlesFor(pages: Mapped[]): string[] {
  const set = new Set<string>(['secret-7q4x', 'secret', 'whitcombe', 's e c r e t', 'x', 'the', 'daniel r. whitcombe', 'zzz-not-there']);
  for (const p of pages) {
    const words = p.text.split(/[\s]+/).filter(Boolean);
    for (let i = 0; i < Math.min(words.length, 12); i++) {
      set.add(words[i]);
      if (i + 1 < words.length) set.add(`${words[i]} ${words[i + 1]}`);
      set.add(words[i].replace(/-/g, ''));
      set.add([...words[i]].join(' '));
    }
  }
  return [...set].map(normalise).filter(Boolean);
}

const SYNTHETIC = [
  'Whit-\ncombe and Whit- combe', 'SECRET - 7Q4X, S E C R E T-7Q4X; secret7q4x', 'aaa SECRET x SECRET',
  'ﬁnance ﬂow ＳＥＣＲＥＴ－７', 'Re\u0301sume\u0301 Résumé', 'SE\u00adCR\u200bET-7Q4X', 'a\r\nb\r\nab', '', '   ', 'x'.repeat(50),
];

describe('prepared counting equals the old counting (SPEC_C C2)', () => {
  const docs = fixturePages();
  docs.push({ file: 'synthetic', pages: SYNTHETIC.map((s) => normaliseMapped(s)) });

  it('has the fixtures to compare', () => {
    expect(docs.length).toBeGreaterThanOrEqual(30);
  });

  for (const { file, pages } of docs) {
    it(`countPrepared and matchSourcesPrepared on ${file}`, () => {
      const prepared = pages.map(preparePage);
      for (const needle of needlesFor(pages)) {
        const ref = oldCountInPages(pages, needle);
        expect(countPrepared(prepared, needle), needle).toEqual(ref);
        expect(countInPages(pages, needle), needle).toEqual(ref);
        for (let p = 0; p < pages.length; p++) {
          for (let v = 0; v < 4; v++) {
            const refM = oldMatchSources(pages[p], needle, v);
            expect(matchSourcesPrepared(prepared[p], needle, v)).toEqual(refM);
            expect(matchSources(pages[p], needle, v)).toEqual(refM);
          }
        }
      }
    });
  }

  it('prepareTexts + countPrepared equals the old countInTexts on plain texts', () => {
    const texts = [...SYNTHETIC, ...docs.flatMap((d) => d.pages.map((p) => p.text))];
    const prepared = prepareTexts(texts);
    for (const needle of needlesFor(texts.map((t) => normaliseMapped(t)))) {
      const ref = oldCountInTexts(texts, needle);
      expect(countPrepared(prepared, needle).count, needle).toBe(ref);
      expect(countInTexts(texts, needle), needle).toBe(ref);
    }
  });
});
