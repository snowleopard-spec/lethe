// §6.1: decrypt, bake annotations and widgets into page content, remove the AcroForm and
// annotations, and save a full unencrypted rewrite: the working copy.
//
// Also done here (see NOTES.md, deviations): content in switched-off optional-content groups is
// deleted and marked-content property lists (which can carry ActualText) are dropped, so the
// working copy the user marks contains exactly what is visible and nothing hidden.

import { mupdf, openPdf, save, allObjects, nameOf } from './util';
import { parseContent, rewriteMarkedContent, serialize, type Operand } from '../../pdf/content';

export type OpenInfo = {
  pageCount: number;
  encrypted: boolean;
  signed: boolean;
  hiddenContentRemoved: number;
};

export function readPageContents(page: mupdf.PDFObject): Uint8Array {
  const c = page.get('Contents');
  const parts: Uint8Array[] = [];
  if (c.isArray()) {
    for (let i = 0; i < c.length; i++) parts.push(c.get(i).readStream().asUint8Array().slice());
  } else if (c.isStream()) parts.push(c.readStream().asUint8Array().slice());
  let len = 0;
  for (const p of parts) len += p.length + 1;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; out[o++] = 0x0a; }
  return out;
}

export function writePageContents(doc: mupdf.PDFDocument, page: mupdf.PDFObject, bytes: Uint8Array): void {
  page.put('Contents', doc.addStream(bytes, {}));
}

/** Content-bearing objects other than pages: form XObjects and tiling patterns. */
export function contentStreamObjects(doc: mupdf.PDFDocument): mupdf.PDFObject[] {
  const out: mupdf.PDFObject[] = [];
  for (const [, ref] of allObjects(doc)) {
    const o = ref.resolve();
    if (!ref.isStream()) continue;
    if (nameOf(o.get('Subtype')) === 'Form' || o.get('PatternType').valueOf() === 1) out.push(ref);
  }
  return out;
}

function hasSignatures(doc: mupdf.PDFDocument): boolean {
  const acro = doc.getTrailer().get('Root').get('AcroForm');
  if (!acro.isNull()) {
    const sigFlags = acro.get('SigFlags');
    if (sigFlags.isNumber() && (sigFlags.asNumber() & 1)) return true;
  }
  for (let i = 0; i < doc.countPages(); i++) {
    const annots = doc.loadPage(i).getObject().get('Annots');
    for (let k = 0; k < annots.length; k++) {
      const a = annots.get(k);
      const ft = nameOf(a.get('FT')) ?? nameOf(a.get('Parent').get('FT'));
      if (ft === 'Sig' && !(a.get('V').isNull() && a.get('Parent').get('V').isNull())) return true;
    }
  }
  return false;
}

/** Returns a predicate: is this OCG/OCMD hidden in the default configuration? */
function ocEvaluator(doc: mupdf.PDFDocument): (o: mupdf.PDFObject) => boolean {
  const ocp = doc.getTrailer().get('Root').get('OCProperties');
  if (ocp.isNull()) return () => false;
  const D = ocp.get('D');
  const base = nameOf(D.get('BaseState')) ?? 'ON';
  const idSet = (arr: mupdf.PDFObject) => {
    const s = new Set<number>();
    for (let i = 0; i < arr.length; i++) { const e = arr.get(i); if (e.isIndirect()) s.add(e.asIndirect()); }
    return s;
  };
  const on = idSet(D.get('ON'));
  const off = idSet(D.get('OFF'));
  const ocgVisible = (g: mupdf.PDFObject): boolean => {
    if (!g.isIndirect()) return true;
    const n = g.asIndirect();
    if (base === 'OFF') return on.has(n);
    return !off.has(n);
  };
  const veVisible = (ve: mupdf.PDFObject): boolean => {
    if (ve.isIndirect() && nameOf(ve.get('Type')) === 'OCG') return ocgVisible(ve);
    const r = ve.resolve();
    if (!r.isArray() || r.length === 0) return true;
    const op = nameOf(r.get(0));
    const args: boolean[] = [];
    for (let i = 1; i < r.length; i++) args.push(veVisible(r.get(i)));
    if (op === 'Not') return !args[0];
    if (op === 'And') return args.every(Boolean);
    if (op === 'Or') return args.some(Boolean);
    return true;
  };
  const visible = (o: mupdf.PDFObject): boolean => {
    const r = o.resolve();
    if (!r.isDictionary()) return true;
    const type = nameOf(r.get('Type'));
    if (type === 'OCMD') {
      const ve = r.get('VE');
      if (!ve.isNull()) return veVisible(ve);
      const ocgs = r.get('OCGs');
      const list: boolean[] = [];
      if (ocgs.isArray()) for (let i = 0; i < ocgs.length; i++) list.push(ocgVisible(ocgs.get(i)));
      else if (!ocgs.isNull()) list.push(ocgVisible(ocgs));
      if (!list.length) return true;
      const p = nameOf(r.get('P')) ?? 'AnyOn';
      if (p === 'AllOn') return list.every(Boolean);
      if (p === 'AnyOff') return list.some((v) => !v);
      if (p === 'AllOff') return list.every((v) => !v);
      return list.some(Boolean);
    }
    return ocgVisible(o);
  };
  return (o) => !visible(o);
}

function rewriteOwner(
  doc: mupdf.PDFDocument,
  content: Uint8Array,
  resources: mupdf.PDFObject,
  hiddenOC: (o: mupdf.PDFObject) => boolean,
): { bytes: Uint8Array; removed: number } {
  const ops = parseContent(content);
  const props = resources.get('Properties');
  const xobjs = resources.get('XObject');
  const { ops: out, removed } = rewriteMarkedContent(
    ops,
    (name, inline: Map<string, Operand> | null) => {
      if (name) { const p = props.get(name); return !p.isNull() && hiddenOC(p); }
      if (inline) return false; // inline OCMD dictionaries cannot reference OCGs; treat as visible
      return false;
    },
    (name) => {
      const x = xobjs.get(name);
      return !x.isNull() && !x.get('OC').isNull() && hiddenOC(x.get('OC'));
    },
  );
  void doc;
  return { bytes: serialize(out), removed };
}

/** Give each page its own Resources dictionary (two levels deep), so pruning is per page. */
function unshareResources(doc: mupdf.PDFDocument): void {
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i).getObject();
    const res = page.getInheritable('Resources');
    const copy = doc.newDictionary();
    if (!res.isNull()) {
      res.forEach((val, key) => {
        const v = val.resolve();
        if (v.isDictionary() && !val.isStream()) {
          const sub = doc.newDictionary();
          v.forEach((vv, kk) => sub.put(kk, vv));
          copy.put(key, sub);
        } else copy.put(key, val);
      });
    }
    page.put('Resources', copy);
    for (const k of ['MediaBox', 'CropBox', 'Rotate']) {
      const v = page.getInheritable(k);
      if (!v.isNull()) page.put(k, v);
    }
  }
  // Remove inheritable entries from the page tree nodes.
  const clean = (node: mupdf.PDFObject) => {
    if (nameOf(node.get('Type')) !== 'Pages') return;
    for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) node.delete(k);
    const kids = node.get('Kids');
    for (let i = 0; i < kids.length; i++) clean(kids.get(i));
  };
  clean(doc.getTrailer().get('Root').get('Pages'));
}

export function inspectOriginal(original: Uint8Array): { needsPassword: boolean } {
  const doc = new mupdf.PDFDocument(original.slice());
  const r = { needsPassword: doc.needsPassword() };
  doc.destroy?.();
  return r;
}

export function flatten(original: Uint8Array, password?: string): { working: Uint8Array; info: OpenInfo } {
  const doc = openPdf(original, password);
  // Do not call needsPassword() again here: after authentication it resets decryption (NOTES.md).
  const encrypted = !doc.getTrailer().get('Encrypt').isNull();
  const signed = hasSignatures(doc);
  doc.bake(true, true);

  const hiddenOC = ocEvaluator(doc);
  let removed = 0;
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i).getObject();
    const { bytes, removed: r } = rewriteOwner(doc, readPageContents(page), page.getInheritable('Resources'), hiddenOC);
    writePageContents(doc, page, bytes);
    removed += r;
  }
  for (const obj of contentStreamObjects(doc)) {
    const { bytes, removed: r } = rewriteOwner(doc, obj.readStream().asUint8Array().slice(), obj.get('Resources'), hiddenOC);
    obj.writeStream(bytes);
    removed += r;
  }
  // No marked-content property references remain; drop OC machinery everywhere.
  for (const [, ref] of allObjects(doc)) {
    const o = ref.resolve();
    if (!o.isDictionary()) continue;
    o.delete('OC');
    const res = o.get('Resources');
    if (res.isDictionary()) res.delete('Properties');
  }
  unshareResources(doc);
  for (let i = 0; i < doc.countPages(); i++) {
    const p = doc.loadPage(i).getObject();
    p.get('Resources').delete('Properties');
    p.delete('Annots');
  }
  const root = doc.getTrailer().get('Root');
  root.delete('AcroForm');
  root.delete('OCProperties');

  const working = save(doc, 'garbage=4,compress,encrypt=none');
  const info: OpenInfo = { pageCount: doc.countPages(), encrypted, signed, hiddenContentRemoved: removed };
  doc.destroy?.();
  return { working, info };
}
