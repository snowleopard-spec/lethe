// Normalisation and occurrence counting (SPEC §7.2).
//
// normalise(s) = NFKC → drop soft hyphens and zero-width characters → lower-case →
// collapse whitespace runs to one space, trim.
//
// NFKC is applied per grapheme cluster so that every output character can be mapped back
// to the source character it came from (needed to tell which matches a mark destroys).
// For all practical text this equals NFKC of the whole string; the unit tests pin that.

const DROP = /[­​‌‍⁠﻿]/g;
const WS = /\s/;

let segmenter: Intl.Segmenter | undefined;
function graphemes(s: string): Array<{ segment: string; index: number }> {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return Array.from(segmenter.segment(s), (g) => ({ segment: g.segment, index: g.index }));
}

export type Mapped = { text: string; map: number[] };

/**
 * Normalise `s`, keeping for each output UTF-16 unit the index of the source unit it came
 * from. If `sourceOf` is given, indexes are translated through it (e.g. code unit -> char).
 */
export function normaliseMapped(s: string, sourceOf?: number[]): Mapped {
  let text = '';
  const map: number[] = [];
  let pendingSpace = -1; // source index of a whitespace run not yet emitted
  for (const g of graphemes(s)) {
    const src = sourceOf ? sourceOf[g.index] : g.index;
    const piece = g.segment.normalize('NFKC').replace(DROP, '').toLowerCase();
    for (const ch of piece) {
      if (WS.test(ch)) {
        if (pendingSpace < 0) pendingSpace = src;
        continue;
      }
      if (pendingSpace >= 0 && text.length > 0) {
        text += ' ';
        map.push(pendingSpace);
      }
      pendingSpace = -1;
      text += ch;
      for (let i = 0; i < ch.length; i++) map.push(src);
    }
  }
  return { text, map };
}

export function normalise(s: string): string {
  return normaliseMapped(s).text;
}

function filterMapped(m: Mapped, drop: (text: string, i: number) => number): Mapped {
  // drop(text, i) returns how many units to drop starting at i (0 = keep this unit)
  let text = '';
  const map: number[] = [];
  for (let i = 0; i < m.text.length; ) {
    const n = drop(m.text, i);
    if (n > 0) {
      i += n;
      continue;
    }
    text += m.text[i];
    map.push(m.map[i]);
    i++;
  }
  return { text, map };
}

/** Haystack variants: plain, hyphen-joins removed, and the space-stripped form of each. */
export function haystackVariants(m: Mapped): Mapped[] {
  const dehyph = filterMapped(m, (t, i) => (t[i] === '-' && t[i + 1] === ' ' ? 2 : 0));
  const strip = (x: Mapped) => filterMapped(x, (t, i) => (t[i] === ' ' ? 1 : 0));
  return [m, dehyph, strip(m), strip(dehyph)];
}

/** Needle for each haystack variant (index-aligned with haystackVariants). */
export function needleVariants(needle: string): string[] {
  const stripped = needle.replace(/ /g, '');
  return [needle, needle, stripped, stripped];
}

/** Start indexes of non-overlapping matches. */
export function findAll(hay: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push(i);
  return out;
}

export type CountResult = { count: number; variant: number };

/**
 * A page ready for counting: its four haystack variants (index-aligned with
 * haystackVariants), built once so that many needles can be counted without normalising
 * the page again (SPEC_C C2).
 */
export type PreparedPage = Mapped[];

export function preparePage(m: Mapped): PreparedPage {
  return haystackVariants(m);
}

/** Normalise and prepare plain page texts (pdf.js, PDFium, strings in the file). */
export function prepareTexts(pages: string[]): PreparedPage[] {
  return pages.map((p) => preparePage(normaliseMapped(p)));
}

/**
 * Occurrences of an already-normalised `needle` across prepared pages. Each variant is
 * summed over all pages (matches never span pages); the occurrence count is the largest
 * variant total.
 */
export function countPrepared(pages: PreparedPage[], needle: string): CountResult {
  const needles = needleVariants(needle);
  const totals = [0, 0, 0, 0];
  for (const hv of pages) {
    for (let v = 0; v < 4; v++) totals[v] += findAll(hv[v].text, needles[v]).length;
  }
  let best = 0;
  for (let v = 1; v < 4; v++) if (totals[v] > totals[best]) best = v;
  return { count: totals[best], variant: best };
}

/** Matches in one prepared page for a given variant, as lists of source indexes (one list per match). */
export function matchSourcesPrepared(page: PreparedPage, needle: string, variant: number): number[][] {
  const hv = page[variant];
  const nv = needleVariants(needle)[variant];
  return findAll(hv.text, nv).map((start) => {
    const s = new Set<number>();
    for (let i = start; i < start + nv.length; i++) s.add(hv.map[i]);
    return [...s];
  });
}

/** Occurrences of an already-normalised `needle` across pages. See countPrepared. */
export function countInPages(pages: Mapped[], needle: string): CountResult {
  return countPrepared(pages.map(preparePage), needle);
}

export function countInTexts(pages: string[], needle: string): number {
  return countPrepared(prepareTexts(pages), needle).count;
}

/** Matches in one page for a given variant. See matchSourcesPrepared. */
export function matchSources(page: Mapped, needle: string, variant: number): number[][] {
  return matchSourcesPrepared(preparePage(page), needle, variant);
}
