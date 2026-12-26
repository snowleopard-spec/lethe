// §6.3–6.6: apply redactions, strip, prune, save; rasterise for Maximum mode.

import { mupdf, openPdf, save, allObjects, isSoftMaskIn, nameOf, pageInfo, pageObject, randomId, streamBytes, withStream } from './util';
import { readPageContents, writePageContents, contentStreamObjects } from './flatten';
import { parseContent, serialize, dropUnusedPaint, resourceUse, emptyUse, type ResourceUse } from '../../pdf/content';
import { splitTJ } from '../../pdf/tj';
import { stripJpegMetadata, isDctOnly } from '../../pdf/jpeg';
import type { Mark, PdfQuad } from '../../model/types';
import { quadBBox } from '../../model/geometry';

import { groupByPage, type MarkRegion } from '../../model/regions';

function addRedact(page: mupdf.PDFPage, quads: PdfQuad[]): void {
  const annot = page.createAnnotation('Redact');
  annot.setQuadPoints(quads);
  let r = quadBBox(quads[0]);
  for (const q of quads) {
    const b = quadBBox(q);
    r = { x0: Math.min(r.x0, b.x0), y0: Math.min(r.y0, b.y0), x1: Math.max(r.x1, b.x1), y1: Math.max(r.y1, b.y1) };
  }
  annot.setRect([r.x0, r.y0, r.x1, r.y1]);
}

const byPage = groupByPage<MarkRegion>;

/** Code length in bytes for a font resource, or null when it isn't fixed (non-Identity CMaps). */
function codeLengthIn(resources: mupdf.PDFObject): (font: string) => 1 | 2 | null {
  return (name) => {
    const fonts = resources.isDictionary() ? resources.get('Font') : null;
    const f = fonts && fonts.isDictionary() ? fonts.get(name) : null;
    if (!f || !f.isDictionary()) return null;
    if (nameOf(f.get('Subtype')) !== 'Type0') return 1;
    const enc = nameOf(f.get('Encoding'));
    return enc === 'Identity-H' || enc === 'Identity-V' ? 2 : null;
  };
}

/**
 * MuPDF TJ-shift workaround (src/pdf/tj.ts): split TJ strings into one element per
 * character code in the page's content and in the form XObjects it uses, before text is
 * removed. Rendering is unchanged. Returns the number of TJ operators split.
 */
export function splitPageTextRuns(doc: mupdf.PDFDocument, page: mupdf.PDFPage): number {
  const pageObj = page.getObject();
  const resources = pageObj.getInheritable('Resources');
  let changed = 0;
  try {
    const r = splitTJ(parseContent(readPageContents(pageObj)), codeLengthIn(resources));
    if (r.changed) { writePageContents(doc, pageObj, serialize(r.ops)); changed += r.changed; }
  } catch { /* unparseable content: leave it; the gate still checks the result */ }
  const seen = new Set<number>();
  const visit = (res: mupdf.PDFObject, depth: number) => {
    const xo = res.isDictionary() ? res.get('XObject') : null;
    if (!xo || !xo.isDictionary() || depth > 8) return;
    xo.forEach((ref: mupdf.PDFObject) => {
      if (!ref.isIndirect() || seen.has(ref.asIndirect())) return;
      seen.add(ref.asIndirect());
      // Read through the reference; resolve() on an image here changed MuPDF's later image redaction.
      if (nameOf(ref.get('Subtype')) !== 'Form' || !ref.isStream()) return;
      const o = ref;
      const own = o.get('Resources');
      const formRes = own.isDictionary() ? own : res;
      try {
        const r = splitTJ(withStream(o, false, parseContent), codeLengthIn(formRes));
        if (r.changed) { ref.writeStream(serialize(r.ops)); changed += r.changed; }
      } catch { /* leave it */ }
      visit(formRes, depth + 1);
    });
  };
  visit(resources, 0);
  return changed;
}

export function applyRegions(doc: mupdf.PDFDocument, regions: MarkRegion[], faults: RedactFaults = {}): void {
  for (const [p, list] of byPage(regions)) {
    const page = doc.loadPage(p);
    if (!faults.skipTjSplit) splitPageTextRuns(doc, page);
    // Pass 1: remove text under the removal geometry. No boxes, nothing else.
    if (!faults.skipTextRemoval) {
      for (const r of list) addRedact(page, r.removal);
      page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE);
    }
    // Pass 2: full-size geometry: blank covered image pixels, remove fully covered line art, draw boxes.
    for (const r of list) addRedact(page, r.box);
    page.applyRedactions(true, faults.skipImageBlanking ? mupdf.PDFPage.REDACT_IMAGE_NONE : mupdf.PDFPage.REDACT_IMAGE_PIXELS,
      mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_NONE);
    page.destroy?.();
  }
}

const CATALOG_KEEP = new Set(['Type', 'Pages', 'Version']);
const PAGES_KEEP = new Set(['Type', 'Kids', 'Count', 'Parent', 'Resources', 'MediaBox', 'CropBox', 'Rotate']);
const PAGE_KEEP = new Set(['Type', 'Parent', 'MediaBox', 'CropBox', 'BleedBox', 'TrimBox', 'ArtBox', 'Rotate', 'Resources', 'Contents', 'UserUnit', 'Group']);
/** Removed from every object in the file (§6.4). */
const STRIP_EVERYWHERE = ['Metadata', 'PieceInfo', 'OC', 'StructParent', 'StructParents', 'AF', 'LastModified', 'Annots', 'AA', 'Thumb'];

function keepOnly(o: mupdf.PDFObject, keep: Set<string>): void {
  const del: string[] = [];
  o.forEach((_v, k) => { if (!keep.has(String(k))) del.push(String(k)); });
  for (const k of del) o.delete(k);
}

/** §6.4 strip. */
export function strip(doc: mupdf.PDFDocument): void {
  // Re-fetch the trailer after edits: MuPDF.js copies it into a new xref section on the first
  // object edit, so an earlier handle goes stale (NOTES.md).
  const root = doc.getTrailer().get('Root');
  keepOnly(root, CATALOG_KEEP);
  doc.getTrailer().delete('Info');
  const walk = (node: mupdf.PDFObject) => {
    const type = nameOf(node.get('Type'));
    if (type === 'Pages') {
      keepOnly(node, PAGES_KEEP);
      const kids = node.get('Kids');
      for (let i = 0; i < kids.length; i++) walk(kids.get(i));
    } else keepOnly(node, PAGE_KEEP);
  };
  walk(root.get('Pages'));
  for (const [, ref] of allObjects(doc)) {
    const o = ref.resolve();
    if (!o.isDictionary()) continue;
    for (const k of STRIP_EVERYWHERE) o.delete(k);
    const res = o.get('Resources');
    if (res.isDictionary()) res.delete('Properties');
    // JPEG APP1/APP13/COM segments.
    if (ref.isStream() && isDctOnly(o.get('Filter'))) {
      // Checked in MuPDF's buffer; copied only when a segment is removed (SPEC_C C5.2).
      const cleaned = withStream(ref, true, (raw) => { const c = stripJpegMetadata(raw); return c === raw ? null : c; });
      if (cleaned) ref.writeRawStream(cleaned);
    }
  }
}

type Owner = { content: Uint8Array; resources: mupdf.PDFObject; write: (bytes: Uint8Array) => void };

function owners(doc: mupdf.PDFDocument): Owner[] {
  const out: Owner[] = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const p = pageObject(doc, i);
    out.push({ content: readPageContents(p), resources: p.getInheritable('Resources'), write: (b) => writePageContents(doc, p, b) });
  }
  for (const o of contentStreamObjects(doc)) out.push({ content: streamBytes(o), resources: o.get('Resources'), write: (b) => o.writeStream(b) });
  for (const [, ref] of allObjects(doc)) {
    const f = ref.resolve();
    if (!f.isDictionary() || nameOf(f.get('Subtype')) !== 'Type3') continue;
    const procs = f.get('CharProcs');
    procs.forEach((p) => out.push({ content: streamBytes(p), resources: f.get('Resources'), write: (b) => p.writeStream(b) }));
  }
  return out;
}

const PRUNE = ['Font', 'XObject', 'ExtGState', 'Pattern', 'Shading'] as const;

/**
 * §6.5: delete resource entries no content stream uses, after dropping pattern and soft-mask
 * selections that redaction left with nothing to paint. Returns the number of changes.
 */
export function pruneResources(doc: mupdf.PDFDocument): number {
  // A category dictionary can be shared; collect use per dictionary identity.
  const uses = new Map<string, { dict: mupdf.PDFObject; names: Set<string> }>();
  let directId = 0;
  let removed = 0;
  for (const own of owners(doc)) {
    if (own.resources.isNull()) continue;
    const parsed = parseContent(own.content);
    const ops = dropUnusedPaint(parsed, isSoftMaskIn(own.resources));
    if (ops !== parsed) { own.write(serialize(ops)); removed++; }
    const use: ResourceUse = resourceUse(ops, emptyUse());
    for (const cat of PRUNE) {
      const d = own.resources.get(cat);
      if (d.isNull()) continue;
      const key = d.isIndirect() ? `n${d.asIndirect()}` : `d${directId++}`;
      const e = uses.get(key) ?? { dict: d, names: new Set<string>() };
      for (const n of use[cat]) e.names.add(n);
      uses.set(key, e);
    }
  }
  for (const { dict, names } of uses.values()) {
    const del: string[] = [];
    dict.forEach((_v, k) => { if (!names.has(String(k))) del.push(String(k)); });
    for (const k of del) { dict.delete(k); removed++; }
  }
  return removed;
}

export const SAVE_OPTS = 'garbage=4,compress,encrypt=none';

function freshId(doc: mupdf.PDFDocument): void {
  const arr = doc.newArray();
  arr.push(doc.newByteString(randomId()));
  arr.push(doc.newByteString(randomId()));
  doc.getTrailer().put('ID', arr);
}

/**
 * Prune until stable (removing a form XObject can make its fonts unused): open the saved
 * bytes, prune, and save again only when something was removed. At most 4 rounds.
 */
function pruneAll(bytes: Uint8Array): Uint8Array {
  for (let i = 0; i < 4; i++) {
    const d = new mupdf.PDFDocument(bytes);
    const n = pruneResources(d);
    if (n > 0) bytes = save(d, SAVE_OPTS);
    d.destroy?.();
    if (n === 0) break;
  }
  return bytes;
}

/** Simulation hooks for negative tests (§10.2). Never set by the app. */
export type RedactFaults = {
  skipTextRemoval?: boolean;
  skipImageBlanking?: boolean;
  skipStrip?: boolean;
  /** Negative test: skip the MuPDF TJ-shift workaround. */
  skipTjSplit?: boolean;
};

/** §6.3: apply the mark regions. Returns a saved (not yet cleaned) document. */
export function applyStage(working: Uint8Array, regions: MarkRegion[], faults: RedactFaults = {}): Uint8Array {
  const doc = openPdf(working);
  applyRegions(doc, regions, faults);
  const out = save(doc, SAVE_OPTS);
  doc.destroy?.();
  return out;
}

/**
 * §6.4–6.5: strip, fresh ID, one full-rewrite save, then prune unused resources (saving
 * again only if any were removed). MuPDF keeps the first /ID element across later saves and
 * renews the second on each save (SPEC_C C5.3: this replaced a save-unchanged round trip
 * and a final open-and-save for the ID).
 */
export function cleanStage(redacted: Uint8Array, faults: RedactFaults = {}): Uint8Array {
  const doc = openPdf(redacted);
  if (!faults.skipStrip) { strip(doc); freshId(doc); }
  const first = save(doc, SAVE_OPTS);
  doc.destroy?.();
  return faults.skipStrip ? first : pruneAll(first);
}

export function redact(working: Uint8Array, regions: MarkRegion[], faults: RedactFaults = {}): Uint8Array {
  return cleanStage(applyStage(working, regions, faults), faults);
}

export type RasterFaults = { blankPage?: number; rotatePage?: number; keepText?: boolean };

/** §6.6: a brand-new document of page images. */
export function rasterise(redacted: Uint8Array, dpi: number, faults: RasterFaults = {}): Uint8Array {
  const src = openPdf(redacted);
  const out = new mupdf.PDFDocument();
  const s = dpi / 72;
  for (let i = 0; i < src.countPages(); i++) {
    const page = src.loadPage(i);
    const b = page.getBounds();
    const w = b[2] - b[0], h = b[3] - b[1];
    const pm = page.toPixmap([s, 0, 0, s, -b[0] * s, -b[1] * s], mupdf.ColorSpace.DeviceRGB, false, false);
    if (faults.blankPage === i) pm.clear(255);
    const px = pm.getPixels();
    let grey = true;
    for (let k = 0; k < px.length; k += 3) if (px[k] !== px[k + 1] || px[k] !== px[k + 2]) { grey = false; break; }
    let use = pm;
    if (grey) use = pm.convertToColorSpace(mupdf.ColorSpace.DeviceGray, false);
    const img = new mupdf.Image(use);
    const ref = out.addImage(img);
    img.destroy?.();
    if (use !== pm) use.destroy?.();
    pm.destroy?.();
    page.destroy?.();
    const resources: Record<string, unknown> = { XObject: { Im0: ref } };
    let content = faults.rotatePage === i ? `q ${-w} 0 0 ${-h} ${w} ${h} cm /Im0 Do Q` : `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    if (faults.keepText) {
      resources.Font = { F1: out.addSimpleFont(new mupdf.Font('Helvetica')) };
      content += ' BT /F1 1 Tf 0 0 Td (x) Tj ET';
    }
    out.insertPage(-1, out.addPage([0, 0, w, h], 0, resources, content));
  }
  src.destroy?.();
  // A new MuPDF document carries /Info inside its catalog; keep only the allowed keys.
  keepOnly(out.getTrailer().get('Root'), CATALOG_KEEP);
  out.getTrailer().delete('Info');
  freshId(out);
  const bytes = save(out, SAVE_OPTS);
  out.destroy?.();
  return bytes;
}
