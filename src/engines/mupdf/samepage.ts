// Check E fast path (owner, 2026-12-19): a page whose drawing inputs are byte-for-byte the same
// in the working copy and the output renders identically, so its two renders need not be made
// and compared. This is a proof, not a guess: anything not proven equal is rendered as before.
//
// Proven equal means, for page i of both files:
//  - every entry of the page dictionary except NOT_DRAWN (below) is deeply equal, where the
//    inheritable entries (Resources, MediaBox, CropBox, Rotate) are taken as inherited;
//  - deeply equal follows every reference: arrays and dictionaries entry by entry (same keys),
//    numbers, names, strings and booleans by value, streams by dictionary and raw bytes;
//  - the document-wide entries that change how pages draw (DOC_DRAWN) are deeply equal.
// Check E renders with annotations off (renderPage: showExtras false), so annotations and
// other non-drawn page entries cannot change its renders.

import { mupdf, withStream } from './util';

/** Page entries MuPDF does not read when drawing a page's contents. */
const NOT_DRAWN = new Set(['Parent', 'Annots', 'Metadata', 'PieceInfo', 'Thumb', 'B', 'StructParents', 'Tabs', 'AA', 'ID', 'PZ', 'SeparationInfo', 'LastModified', 'Dur', 'Trans', 'ArtBox', 'BleedBox', 'TrimBox', 'BoxColorInfo']);
const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];
/** Catalog entries that change how every page draws: optional content (layers), output intents. */
const DOC_DRAWN = ['OCProperties', 'OutputIntents'];

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let i = 0;
  if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
    const n = a.length >> 2;
    const a32 = new Uint32Array(a.buffer, a.byteOffset, n), b32 = new Uint32Array(b.buffer, b.byteOffset, n);
    for (; i < n; i++) if (a32[i] !== b32[i]) return false;
    i = n << 2;
  }
  for (; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function keysOf(o: mupdf.PDFObject): string[] {
  const keys: string[] = [];
  o.forEach((_v, k) => keys.push(String(k)));
  return keys.sort();
}

/** Deep, reference-following equality of two objects from two documents (see top). */
export class Comparer {
  /** Results per pair of indirect objects; a pair being compared counts as equal (cycles). */
  private memo = new Map<string, boolean>();

  equal(x: mupdf.PDFObject, y: mupdf.PDFObject, depth = 0): boolean {
    if (depth > 100) return false; // not proven
    if (x.isIndirect() && y.isIndirect()) {
      const key = `${x.asIndirect()}:${y.asIndirect()}`;
      const known = this.memo.get(key);
      if (known !== undefined) return known;
      this.memo.set(key, true);
      const r = this.value(x, y, depth);
      this.memo.set(key, r);
      return r;
    }
    return this.value(x, y, depth);
  }

  /**
   * `x`, `y` as given (a reference or a direct object): MuPDF only reports a stream, and only
   * reads its bytes, through the reference, so stream tests use the objects as given and all
   * other tests their resolved values.
   */
  private value(xo: mupdf.PDFObject, yo: mupdf.PDFObject, depth: number): boolean {
    if (xo.isStream() !== yo.isStream()) return false;
    if (xo.isStream()) {
      if (!this.dict(xo.resolve(), yo.resolve(), depth, new Set())) return false;
      return withStream(xo, true, (a) => withStream(yo, true, (b) => bytesEqual(a, b)));
    }
    const x = xo.resolve(), y = yo.resolve();
    if (x.isNull() || y.isNull()) return x.isNull() && y.isNull();
    if (x.isBoolean() || y.isBoolean()) return x.isBoolean() && y.isBoolean() && x.asBoolean() === y.asBoolean();
    if (x.isNumber() || y.isNumber()) return x.isNumber() && y.isNumber() && x.isInteger() === y.isInteger() && x.asNumber() === y.asNumber();
    if (x.isName() || y.isName()) return x.isName() && y.isName() && x.asName() === y.asName();
    if (x.isString() || y.isString()) return x.isString() && y.isString() && bytesEqual(x.asByteString(), y.asByteString());
    if (x.isArray() || y.isArray()) {
      if (!x.isArray() || !y.isArray() || x.length !== y.length) return false;
      for (let i = 0; i < x.length; i++) if (!this.equal(x.get(i), y.get(i), depth + 1)) return false;
      return true;
    }
    if (x.isDictionary() || y.isDictionary()) {
      if (!x.isDictionary() || !y.isDictionary()) return false;
      return this.dict(x, y, depth, new Set());
    }
    return false; // a type not handled here: not proven
  }

  /** Same keys (less `skip`) with deeply equal values. */
  dict(x: mupdf.PDFObject, y: mupdf.PDFObject, depth: number, skip: Set<string>): boolean {
    const kx = keysOf(x).filter((k) => !skip.has(k)), ky = keysOf(y).filter((k) => !skip.has(k));
    if (kx.length !== ky.length || kx.some((k, i) => k !== ky[i])) return false;
    for (const k of kx) if (!this.equal(x.get(k), y.get(k), depth + 1)) return false;
    return true;
  }
}

/**
 * For each page, whether it is proven to draw the same in both documents (see top). A shared
 * comparer is used, so fonts and other objects used on many pages are compared once.
 */
export function unchangedPages(a: mupdf.PDFDocument, b: mupdf.PDFDocument): boolean[] {
  const n = a.countPages();
  const out = new Array<boolean>(n).fill(false);
  if (b.countPages() !== n) return out;
  const cmp = new Comparer();
  const ca = a.getTrailer().get('Root'), cb = b.getTrailer().get('Root');
  for (const k of DOC_DRAWN) if (!cmp.equal(ca.get(k), cb.get(k))) return out;
  const skip = new Set([...NOT_DRAWN, ...INHERITED]);
  for (let i = 0; i < n; i++) {
    const pa = pageDict(a, i), pb = pageDict(b, i);
    out[i] = cmp.dict(pa, pb, 0, skip) && INHERITED.every((k) => cmp.equal(pa.getInheritable(k), pb.getInheritable(k)));
  }
  return out;
}

function pageDict(doc: mupdf.PDFDocument, i: number): mupdf.PDFObject {
  return doc.findPage(i);
}
