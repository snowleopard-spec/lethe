// The MuPDF engine as one object. Runs inside the MuPDF worker in the app, and directly in Node
// for the test suite. Documents are held as bytes under a key ('working', 'output', ...).

import { type Stats, mupdf, openPdf, pageInfo, pageChars, charsToWords, mappedFromChars, textFromChars, renderPage, toRGBA, NeedsPasswordError } from './util';
import { flatten, inspectOriginal, type OpenInfo } from './flatten';
import { applyStage, cleanStage, rasterise, type RedactFaults, type RasterFaults } from './redact';
import { checkB1, checkB2, checkB3, checkE, checkD } from './checks';
import { checkStructure } from './structure';
import type { Char, GateDetail, Mark, PageInfo, PdfQuad, SearchListEntry, Word } from '../../model/types';
import { markRegions, type MarkRegion } from '../../model/regions';
import { countInPages, matchSources, normalise } from '../../model/normalise';
import { invert, quadsIntersect, transformQuad } from '../../model/geometry';

export type FindHit = { page: number; quads: PdfQuad[]; text: string };

export type RedactOptions = { maximum: boolean; dpi: 200 | 300; faults?: RedactFaults; rasterFaults?: RasterFaults };

export class MupdfEngine {
  private docs = new Map<string, Uint8Array>();
  private charCache = new Map<string, Char[]>();
  /**
   * One parsed document per key, opened on first use and kept until the key changes.
   * Re-opening per call copied the whole file into MuPDF's 2 GB heap each time, and loaded
   * pages kept those copies alive until garbage collection: a 184 MB, 17-page PDF ran out
   * of memory (owner's log, 2026-12-17). Read-only use only: never modify these.
   */
  private parsed = new Map<string, mupdf.PDFDocument>();

  private drop(key: string): void {
    this.parsed.get(key)?.destroy?.();
    this.parsed.delete(key);
    for (const k of [...this.charCache.keys()]) if (k.startsWith(key + ':')) this.charCache.delete(k);
  }

  /**
   * Close every parsed document (cached text stays): the redaction and save steps open
   * and write whole-file copies of their own, so they get the heap to themselves.
   */
  private releaseParsed(): void {
    for (const d of this.parsed.values()) d.destroy?.();
    this.parsed.clear();
  }

  load(key: string, bytes: Uint8Array): void {
    this.drop(key);
    this.docs.set(key, bytes);
  }

  unload(key: string): void {
    this.drop(key);
    this.docs.delete(key);
  }

  clear(): void {
    for (const k of [...this.parsed.keys()]) this.drop(k);
    this.docs.clear();
    this.charCache.clear();
  }

  get(key: string): Uint8Array {
    const b = this.docs.get(key);
    if (!b) throw new Error(`no document "${key}"`);
    return b;
  }

  private open(key: string): mupdf.PDFDocument {
    let d = this.parsed.get(key);
    if (!d) {
      d = new mupdf.PDFDocument(this.get(key));
      this.parsed.set(key, d);
    }
    return d;
  }

  private chars(key: string, page: number): Char[] {
    const ck = `${key}:${page}`;
    let c = this.charCache.get(ck);
    if (!c) {
      const d = this.open(key);
      c = pageChars(d, page);
      this.charCache.set(ck, c);
    }
    return c;
  }

  // ---------- open / flatten ----------

  inspect(original: Uint8Array): { needsPassword: boolean } {
    return inspectOriginal(original);
  }

  /** §6.1. Stores and returns the working copy. Throws 'needs-password' if the password is wrong. */
  flatten(original: Uint8Array, password?: string): { working: Uint8Array; info: OpenInfo } | { error: 'needs-password' } {
    try {
      const r = flatten(original, password);
      this.load('working', r.working);
      return { working: r.working.slice(), info: r.info };
    } catch (e) {
      if (e instanceof NeedsPasswordError) return { error: 'needs-password' };
      throw e;
    }
  }

  // ---------- viewing ----------

  pageInfos(key: string): PageInfo[] {
    const d = this.open(key);
    const out: PageInfo[] = [];
    for (let i = 0; i < d.countPages(); i++) out.push(pageInfo(d, i));
    return out;
  }

  render(key: string, page: number, scale: number): { width: number; height: number; rgba: Uint8ClampedArray } {
    const d = this.open(key);
    const r = renderPage(d, page, scale);
    return { width: r.width, height: r.height, rgba: toRGBA(r) };
  }

  /** Words in page space. */
  /** Every character on a page (spaces included), in reading order, page space. For the text tool. */
  charsOn(key: string, page: number): Char[] {
    return this.chars(key, page);
  }

  words(key: string, page: number): Word[] {
    return charsToWords(this.chars(key, page));
  }

  pageTexts(key: string): string[] {
    const d = this.open(key);
    const n = d.countPages();
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(textFromChars(this.chars(key, i)));
    return out;
  }

  private pageCount(key: string): number {
    const d = this.open(key);
    const n = d.countPages();
    return n;
  }

  /** Find & mark all (§4.2): every match on every page, as user-space quads (one per line). */
  findAll(key: string, term: string): FindHit[] {
    const needle = normalise(term);
    if (!needle) return [];
    const infos = this.pageInfos(key);
    const hits: FindHit[] = [];
    for (let p = 0; p < infos.length; p++) {
      const chars = this.chars(key, p);
      const mapped = mappedFromChars(chars);
      const { count, variant } = countInPages([mapped], needle);
      if (!count) continue;
      const inv = invert(infos[p].transform);
      for (const src of matchSources(mapped, needle, variant)) {
        const idx = src.filter((i) => i >= 0).sort((a, b) => a - b);
        if (!idx.length) continue;
        const quads: PdfQuad[] = [];
        let lineStart = 0;
        for (let k = 1; k <= idx.length; k++) {
          if (k === idx.length || chars[idx[k]].line !== chars[idx[lineStart]].line) {
            const a = chars[idx[lineStart]].quad, b = chars[idx[k - 1]].quad;
            quads.push(transformQuad(inv, [a[0], a[1], b[2], b[3], a[4], a[5], b[6], b[7]]));
            lineStart = k;
          }
        }
        hits.push({ page: p, quads, text: idx.map((i) => chars[i].c).join('') });
      }
    }
    return hits;
  }

  /**
   * Count matches of `needle` in `key` that intersect any mark's removal geometry (markedCount),
   * and the total (before['mupdf']).
   */
  private markedAndTotal(key: string, needle: string, regions: MarkRegion[]): { total: number; marked: number } {
    const n = this.pageCount(key);
    const pages = Array.from({ length: n }, (_, p) => mappedFromChars(this.chars(key, p)));
    const { count, variant } = countInPages(pages, needle);
    let marked = 0;
    for (let p = 0; p < n; p++) {
      const regs = regions.filter((r) => r.page === p);
      if (!regs.length) continue;
      const chars = this.chars(key, p);
      for (const src of matchSources(pages[p], needle, variant)) {
        if (src.some((i) => i >= 0 && regs.some((r) => r.removal.some((q) => quadsIntersect(chars[i].quad, q))))) marked++;
      }
    }
    return { total: count, marked };
  }

  /** "Also appears N times unmarked" per text mark (§4.2). */
  unmarkedDuplicates(key: string, marks: Mark[]): Record<string, number> {
    const regions = this.regions(marks, key);
    const out: Record<string, number> = {};
    for (const m of marks) {
      if (m.kind !== 'text') continue;
      const needle = normalise(m.text);
      if (!needle) continue;
      const { total, marked } = this.markedAndTotal(key, needle, regions);
      out[m.id] = Math.max(0, total - marked);
    }
    return out;
  }

  /**
   * §6.2: the search list with markedCount and before['mupdf'] filled in. The orchestrator
   * fills before['pdfjs'] and before['pdfium'].
   */
  searchList(key: string, marks: Mark[]): SearchListEntry[] {
    const regions = this.regions(marks, key);
    const entries: SearchListEntry[] = [];
    for (const m of marks) {
      const needles = new Map<string, SearchListEntry['source']>();
      if (m.kind === 'text') {
        const n = normalise(m.text);
        if (n) needles.set(n, 'marked-text');
      } else {
        const reg = regions.find((r) => r.markId === m.id)!;
        const chars = this.chars(key, m.page);
        const under = chars.map((c, i) => ({ c, i })).filter(({ c }) => reg.removal.some((q) => quadsIntersect(c.quad, q)));
        const byLine = new Map<number, Char[]>();
        for (const { c } of under) byLine.set(c.line, [...(byLine.get(c.line) ?? []), c]);
        for (const line of byLine.values()) {
          const text = line.map((c) => c.c).join('');
          const phrase = normalise(text);
          // Unreadable text (U+FFFD) cannot be searched for; Check B covers it.
          for (const w of phrase.split(' ')) if (w.length >= 3 && !w.includes('\uFFFD')) needles.set(w, 'text-under-area');
          if (phrase.length >= 3 && !phrase.includes('\uFFFD')) needles.set(phrase, 'text-under-area');
        }
      }
      for (const [needle, source] of needles) {
        const { total, marked } = this.markedAndTotal(key, needle, regions);
        entries.push({ markId: m.id, needle, source, markedCount: marked, before: { mupdf: total, pdfjs: 0, pdfium: 0 } });
      }
    }
    return entries;
  }

  // ---------- pipeline ----------

  /** §6.3: apply marks to the working copy; stores 'applied'. */
  applyMarks(marks: Mark[], faults?: RedactFaults): void {
    const regions = this.regions(marks);
    this.releaseParsed();
    this.load('applied', applyStage(this.get('working'), regions, faults));
  }

  /** §6.4–6.5 (+ §6.6 in Maximum mode). Stores 'output' (and 'intermediate'). Returns the output bytes. */
  clean(opts: RedactOptions): { output: Uint8Array; intermediate?: Uint8Array } {
    this.releaseParsed();
    const redacted = cleanStage(this.get('applied'), opts.faults);
    this.unload('applied');
    if (!opts.maximum) {
      this.load('output', redacted);
      return { output: redacted.slice() };
    }
    this.load('intermediate', redacted);
    return { output: new Uint8Array(0), intermediate: redacted.slice() };
  }

  /** §6.6 (Maximum mode): rasterise 'intermediate' into 'output'. */
  rasterise(opts: RedactOptions): Uint8Array {
    this.releaseParsed();
    const raster = rasterise(this.get('intermediate'), opts.dpi, opts.rasterFaults);
    this.load('output', raster);
    return raster.slice();
  }

  // ---------- gate checks ----------

  /** Page-space geometry of each mark, with adaptive text removal bands (one source for pipeline and gate). */
  regions(marks: Mark[], key = 'working'): MarkRegion[] {
    return markRegions(marks, this.pageInfos(key), (p) => this.chars(key, p));
  }

  checkB(key: string, regions: MarkRegion[], parts: { b2: boolean; b3: boolean }): { b1: GateDetail[]; b2: GateDetail[]; b3: GateDetail[] } {
    const d = this.open(key);
    return {
      b1: checkB1(d, regions),
      b2: parts.b2 ? checkB2(d, regions) : [],
      b3: parts.b3 ? checkB3(d, regions) : [],
    };
  }

  /** Check C, with milliseconds per part for the log. */
  checkC(key: string, needles: string[], maximum: boolean): { details: GateDetail[]; stats: Stats } {
    const stats: Stats = {};
    return { details: checkStructure(this.get(key), { maximum, needles }, stats), stats };
  }

  /** Check E, with milliseconds per part for the log. */
  checkE(beforeKey: string, afterKey: string, regions: MarkRegion[]): { e1: GateDetail[]; e2: GateDetail[]; stats: Stats } {
    const a = this.open(beforeKey), b = this.open(afterKey);
    const stats: Stats = {};
    return { ...checkE(a, b, regions, 2, stats), stats };
  }

  checkD(redactedKey: string, rasterKey: string, dpi: number): GateDetail[] {
    const a = this.open(redactedKey), b = this.open(rasterKey);
    return checkD(a, b, dpi);
  }

  /** Check that a document opens and every page renders (§10.3). */
  opensCleanly(key: string): boolean {
    const d = openPdf(this.get(key));
    for (let i = 0; i < d.countPages(); i++) renderPage(d, i, 0.25);
    d.destroy?.();
    return true;
  }
}
