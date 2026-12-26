import { wasmModule } from './heap'; // first: before 'mupdf' loads
import * as mupdf from 'mupdf';
import type { Char, Matrix, PageInfo, PdfQuad, Word } from '../../model/types';
import { normaliseMapped, type Mapped } from '../../model/normalise';
import type { Raster } from '../../gate/pixels';

export type { Raster };

export { mupdf };

/** For getBounds() of a fill: exact bounds (a zero-width stroke widens them by its miter, 10 pt). The library accepts null; its types do not. */
export const NO_STROKE = null as unknown as mupdf.StrokeState;

// MuPDF.js: `get()` of a missing key returns the shared PDFObject.Null, whose resolve() throws
// (it has no document). Make resolve() of a null object return the null itself.
{
  const proto = mupdf.PDFObject.prototype as { resolve: () => mupdf.PDFObject; __letheSafe?: boolean };
  if (!proto.__letheSafe) {
    const orig = proto.resolve;
    proto.resolve = function (this: mupdf.PDFObject) { return this.isNull() ? this : orig.call(this); };
    // Same for get() and forEach() on a null object (e.g. a.get('Parent').get('FT')).
    const p2 = mupdf.PDFObject.prototype as unknown as { get: (...a: unknown[]) => mupdf.PDFObject; forEach: (...a: unknown[]) => void };
    const origGet = p2.get, origEach = p2.forEach;
    p2.get = function (this: mupdf.PDFObject, ...a: unknown[]) { return this.isNull() ? this : origGet.apply(this, a); };
    p2.forEach = function (this: mupdf.PDFObject, ...a: unknown[]) { if (!this.isNull()) origEach.apply(this, a); };
    proto.__letheSafe = true;
  }
}

/** Milliseconds per part of a check (C, E), for the diagnostic log (numbers only). */
export type Stats = Record<string, number>;

/** Add the time `fn` takes to `stats[key]`. */
export function timeInto<T>(stats: Stats | undefined, key: string, fn: () => T): T {
  if (!stats) return fn();
  const t0 = performance.now();
  try { return fn(); } finally { stats[key] = (stats[key] ?? 0) + performance.now() - t0; }
}

export class NeedsPasswordError extends Error {
  constructor() { super('needs-password'); }
}

export function openPdf(bytes: Uint8Array, password?: string): mupdf.PDFDocument {
  const doc = new mupdf.PDFDocument(bytes); // MuPDF copies the bytes into its own heap
  if (doc.needsPassword()) {
    if (!password || !doc.authenticatePassword(password)) throw new NeedsPasswordError();
  }
  return doc;
}

export function save(doc: mupdf.PDFDocument, opts: string): Uint8Array {
  const buf = doc.saveToBuffer(opts);
  const out = buf.asUint8Array().slice();
  buf.destroy?.();
  return out;
}

/**
 * Run `fn` on a stream's bytes, then free MuPDF's buffer at once instead of leaving it to
 * garbage collection (SPEC_C C5.2). The bytes are a view into MuPDF's heap, valid only
 * inside `fn`: make no MuPDF call there, and copy anything kept.
 */
export function withStream<T>(o: mupdf.PDFObject, raw: boolean, fn: (bytes: Uint8Array) => T): T {
  const buf = raw ? o.readRawStream() : o.readStream();
  try {
    return fn(buf.asUint8Array());
  } finally {
    buf.destroy?.();
  }
}

/** A copy of a stream's (decoded, or with `raw` undecoded) bytes; MuPDF's buffer is freed. */
export function streamBytes(o: mupdf.PDFObject, raw = false): Uint8Array {
  return withStream(o, raw, (b) => b.slice());
}

/**
 * A page's dictionary. The page itself is released at once: a loaded page keeps its whole
 * document (and the file's bytes) alive until garbage collection.
 */
export function pageObject(doc: mupdf.PDFDocument, i: number): mupdf.PDFObject {
  const page = doc.loadPage(i);
  const o = page.getObject();
  page.destroy?.();
  return o;
}

export function pageInfo(doc: mupdf.PDFDocument, i: number): PageInfo {
  const page = doc.loadPage(i);
  const b = page.getBounds();
  const t = page.getTransform() as Matrix;
  page.destroy?.();
  return { width: b[2] - b[0], height: b[3] - b[1], transform: t };
}

/** Characters of a page with page-space quads and a line id. Synthesises no characters. */
export function pageChars(doc: mupdf.PDFDocument, i: number): Char[] {
  const page = doc.loadPage(i);
  const st = page.toStructuredText('preserve-whitespace');
  const chars: Char[] = [];
  let line = -1;
  st.walk({
    beginLine() { line++; },
    onChar(c: string, _o: unknown, _f: unknown, _s: unknown, quad: number[]) {
      chars.push({ c, quad: quad.slice(0, 8) as PdfQuad, line });
    },
  });
  st.destroy?.();
  page.destroy?.();
  return chars;
}

/**
 * Page text for counting, with a map from each normalised character to its source char index
 * (-1 for line breaks we insert).
 */
export function mappedFromChars(chars: Char[]): Mapped {
  let s = '';
  const sourceOf: number[] = [];
  for (let k = 0; k < chars.length; k++) {
    if (k > 0 && chars[k].line !== chars[k - 1].line) {
      s += '\n';
      sourceOf.push(-1);
    }
    s += chars[k].c;
    for (let u = 0; u < chars[k].c.length; u++) sourceOf.push(k);
  }
  return normaliseMapped(s, sourceOf);
}

export function textFromChars(chars: Char[]): string {
  let s = '';
  for (let k = 0; k < chars.length; k++) {
    if (k > 0 && chars[k].line !== chars[k - 1].line) s += '\n';
    s += chars[k].c;
  }
  return s;
}

export function charsToWords(chars: Char[]): Word[] {
  const words: Word[] = [];
  let cur: Char[] = [];
  const flush = () => {
    if (!cur.length) return;
    const a = cur[0].quad, b = cur[cur.length - 1].quad;
    words.push({ text: cur.map((c) => c.c).join(''), quad: [a[0], a[1], b[2], b[3], a[4], a[5], b[6], b[7]], line: cur[0].line });
    cur = [];
  };
  for (const ch of chars) {
    if (cur.length && ch.line !== cur[0].line) flush();
    if (/\s/.test(ch.c)) { flush(); continue; }
    cur.push(ch);
  }
  flush();
  return words;
}


/** Render a page (contents only; annotations are baked away) to RGB. */
export function renderPage(doc: mupdf.PDFDocument, i: number, scale: number): Raster {
  const page = doc.loadPage(i);
  const pm = page.toPixmap([scale, 0, 0, scale, 0, 0], mupdf.ColorSpace.DeviceRGB, false, false);
  const r: Raster = { width: pm.getWidth(), height: pm.getHeight(), n: pm.getNumberOfComponents() /* MuPDF's n: includes alpha */, data: pm.getPixels().slice(), scale };
  pm.destroy?.();
  page.destroy?.();
  return r;
}

export function toRGBA(r: Raster): Uint8ClampedArray {
  const out = new Uint8ClampedArray(r.width * r.height * 4);
  for (let p = 0, q = 0; p < r.width * r.height; p++, q += r.n) {
    out[p * 4] = r.data[q];
    out[p * 4 + 1] = r.data[q + 1];
    out[p * 4 + 2] = r.data[q + 2];
    out[p * 4 + 3] = 255;
  }
  return out;
}

/** Iterate every object number that holds a non-null object. */
export function* allObjects(doc: mupdf.PDFDocument): Generator<[number, mupdf.PDFObject]> {
  const n = doc.countObjects();
  for (let num = 1; num < n; num++) {
    const ref = doc.newIndirect(num);
    const obj = ref.resolve();
    if (obj.isNull()) continue;
    yield [num, ref];
  }
}

export function nameOf(o: mupdf.PDFObject): string | null {
  const r = o.resolve();
  return r.isName() ? r.asName() : null;
}

/** Whether `name` in these resources' /ExtGState sets a soft mask (not /SMask /None). */
export function isSoftMaskIn(resources: mupdf.PDFObject): (name: string) => boolean {
  return (name) => resources.get('ExtGState').get(name).get('SMask').isDictionary();
}

export function randomId(): Uint8Array {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return b;
}

/** MuPDF's wasm heap size in bytes (it only grows, so this is also the run's peak), or -1. */
export function heapBytes(): number {
  return wasmModule.HEAPU8?.length ?? -1;
}
