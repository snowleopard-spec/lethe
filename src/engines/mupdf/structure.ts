// Check C: clean-file structure (§7.4, and the tighter Maximum-mode rules of §7.6).

import { mupdf, allObjects, isSoftMaskIn, nameOf, pageObject, streamBytes, timeInto, withStream, type Stats } from './util';
import { readPageContents } from './flatten';
import { parseContent, dropUnusedPaint, resourceUse, IMAGE_ONLY_OPS, ContentSyntaxError } from '../../pdf/content';
import { jpegHasForbiddenSegments, filterNames } from '../../pdf/jpeg';
import { countPrepared, prepareTexts } from '../../model/normalise';
import type { GateDetail } from '../../model/types';

export const DISALLOWED = new Set([
  'Annots', 'AcroForm', 'Outlines', 'Names', 'Dests', 'OpenAction', 'AA', 'JS', 'JavaScript', 'EmbeddedFiles',
  'Thumb', 'PieceInfo', 'Metadata', 'StructTreeRoot', 'MarkInfo', 'OCProperties', 'PageLabels', 'URI', 'Launch',
  'SubmitForm', 'RichMedia',
]);

const STREAM = ['Length', 'Filter', 'DecodeParms', 'DL'];
const set = (...k: string[]) => new Set(k);

/** Allowed keys per object kind. Every tuning change needs a fixture and a test (§7.4). */
export const ALLOW: Record<string, Set<string>> = {
  trailer: set('Root', 'Size', 'ID', 'Info'),
  info: set('Producer'),
  catalog: set('Type', 'Pages', 'Version'),
  pages: set('Type', 'Kids', 'Count', 'Parent', 'Resources', 'MediaBox', 'CropBox', 'Rotate'),
  page: set('Type', 'Parent', 'MediaBox', 'CropBox', 'BleedBox', 'TrimBox', 'ArtBox', 'Rotate', 'Resources', 'Contents', 'UserUnit', 'Group'),
  resources: set('Font', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'ProcSet', 'Properties'),
  content: set(...STREAM),
  font: set('Type', 'Subtype', 'BaseFont', 'FirstChar', 'LastChar', 'Widths', 'FontDescriptor', 'Encoding', 'ToUnicode', 'DescendantFonts', 'Name', 'FontBBox', 'FontMatrix', 'CharProcs', 'Resources'),
  cidfont: set('Type', 'Subtype', 'BaseFont', 'CIDSystemInfo', 'FontDescriptor', 'DW', 'W', 'DW2', 'W2', 'CIDToGIDMap'),
  fontdescriptor: set('Type', 'FontName', 'FontFamily', 'FontStretch', 'FontWeight', 'Flags', 'FontBBox', 'ItalicAngle', 'Ascent', 'Descent', 'Leading', 'CapHeight', 'XHeight', 'StemV', 'StemH', 'AvgWidth', 'MaxWidth', 'MissingWidth', 'FontFile', 'FontFile2', 'FontFile3', 'CharSet', 'CIDSet', 'Style', 'Lang', 'FD'),
  fontfile: set(...STREAM, 'Length1', 'Length2', 'Length3', 'Subtype'),
  cmap: set(...STREAM, 'Type', 'CMapName', 'CIDSystemInfo', 'UseCMap', 'WMode'),
  encoding: set('Type', 'BaseEncoding', 'Differences'),
  cidsysteminfo: set('Registry', 'Ordering', 'Supplement'),
  image: set(...STREAM, 'Type', 'Subtype', 'Width', 'Height', 'ColorSpace', 'BitsPerComponent', 'Intent', 'ImageMask', 'Mask', 'Decode', 'Interpolate', 'SMask', 'SMaskInData', 'Name', 'Matte'),
  form: set(...STREAM, 'Type', 'Subtype', 'FormType', 'BBox', 'Matrix', 'Resources', 'Group', 'Name'),
  group: set('Type', 'S', 'CS', 'I', 'K'),
  extgstate: set('Type', 'LW', 'LC', 'LJ', 'ML', 'D', 'RI', 'OP', 'op', 'OPM', 'Font', 'BG', 'BG2', 'UCR', 'UCR2', 'TR', 'TR2', 'HT', 'FL', 'SM', 'SA', 'BM', 'SMask', 'CA', 'ca', 'AIS', 'TK'),
  softmask: set('Type', 'S', 'G', 'BC', 'TR'),
  pattern: set(...STREAM, 'Type', 'PatternType', 'PaintType', 'TilingType', 'BBox', 'XStep', 'YStep', 'Resources', 'Matrix', 'Shading', 'ExtGState'),
  shading: set(...STREAM, 'ShadingType', 'ColorSpace', 'Background', 'BBox', 'AntiAlias', 'Coords', 'Domain', 'Function', 'Extend', 'BitsPerCoordinate', 'BitsPerComponent', 'BitsPerFlag', 'Decode', 'VerticesPerRow', 'Matrix'),
  function: set(...STREAM, 'FunctionType', 'Domain', 'Range', 'Size', 'BitsPerSample', 'Order', 'Encode', 'Decode', 'C0', 'C1', 'N', 'Functions', 'Bounds'),
  decodeparms: set('Predictor', 'Colors', 'BitsPerComponent', 'Columns', 'EarlyChange', 'K', 'EndOfLine', 'EncodedByteAlign', 'Rows', 'EndOfBlock', 'BlackIs1', 'DamagedRowsBeforeError', 'ColorTransform', 'JBIG2Globals'),
  iccstream: set(...STREAM, 'N', 'Alternate', 'Range'),
  cscalib: set('WhitePoint', 'BlackPoint', 'Gamma', 'Matrix', 'Range'),
  devicenattrs: set('Subtype', 'Colorants', 'Process', 'MixingHints'),
  devicenprocess: set('ColorSpace', 'Components'),
  mixinghints: set('Solidities', 'PrintingOrder', 'DotGain'),
  fontstyle: set('Panose'),
  jbig2globals: set(...STREAM),
  lookup: set(...STREAM),
  // Halftone type 5 (colorant-keyed sub-halftones) is not allowed: its keys are colorant names.
  halftone: set('Type', 'HalftoneType', 'HalftoneName', 'Frequency', 'Angle', 'SpotFunction', 'AccurateScreens', 'TransferFunction', 'Width', 'Height', 'Width2', 'Height2', 'Xsquare', 'Ysquare', ...STREAM),
};

type Fail = (d: GateDetail) => void;

class Walker {
  seen = new Set<string>();
  reached = new Set<number>();
  constructor(readonly fail: Fail) {}

  visit(o: mupdf.PDFObject, kind: string, where: string): void {
    if (o.isIndirect()) {
      const num = o.asIndirect();
      this.reached.add(num);
      const key = `${num}:${kind}`;
      if (this.seen.has(key)) return;
      this.seen.add(key);
      where = `object ${num}`;
    }
    const r = o.resolve();
    if (r.isNull() || r.isNumber() || r.isName() || r.isString() || r.isBoolean()) return;
    if (r.isArray()) {
      this.visitArray(r, kind, where);
      return;
    }
    if (!r.isDictionary()) return;
    if (kind === 'xobject') kind = nameOf(r.get('Subtype')) === 'Image' ? 'image' : nameOf(r.get('Subtype')) === 'Form' ? 'form' : 'unknown-xobject';
    if (kind === 'font') {
      const st = nameOf(r.get('Subtype'));
      if (st === 'CIDFontType0' || st === 'CIDFontType2') kind = 'cidfont';
    }
    if (kind === 'pagenode') kind = nameOf(r.get('Type')) === 'Pages' ? 'pages' : 'page';
    if (kind === 'colorspace-dict') return; // handled in array visitor
    const allow = ALLOW[kind];
    if (!allow) {
      this.fail({ message: `${where}: unexpected object of kind "${kind}"` });
      return;
    }
    r.forEach((val, k) => {
      const key = String(k);
      if (!allow.has(key)) {
        this.fail({ message: `${where} (${kind}): unexpected key /${key}` });
        return;
      }
      this.child(val, kind, key, where);
    });
  }

  visitArray(r: mupdf.PDFObject, kind: string, where: string): void {
    if (kind === 'colorspace') {
      const fam = nameOf(r.get(0));
      for (let i = 1; i < r.length; i++) {
        const e = r.get(i);
        if (fam === 'ICCBased' && i === 1) this.visit(e, 'iccstream', where);
        else if ((fam === 'CalRGB' || fam === 'CalGray' || fam === 'Lab') && i === 1) this.visit(e, 'cscalib', where);
        else if (fam === 'DeviceN' && i === 4) this.visit(e, 'devicenattrs', where);
        else if ((fam === 'Separation' && i === 3) || (fam === 'DeviceN' && i === 3)) this.visit(e, 'function', where);
        else if (fam === 'Indexed' && i === 3) this.visit(e, 'lookup', where);
        else this.visit(e, 'colorspace', where);
      }
      return;
    }
    for (let i = 0; i < r.length; i++) this.visit(r.get(i), kind, where);
  }

  child(val: mupdf.PDFObject, kind: string, key: string, where: string): void {
    const map: Record<string, Record<string, string>> = {
      trailer: { Root: 'catalog', Info: 'info' },
      catalog: { Pages: 'pagenode' },
      pages: { Kids: 'pagenode', Resources: 'resources', Parent: 'skip' },
      page: { Resources: 'resources', Contents: 'content', Group: 'group', Parent: 'skip' },
      resources: { Font: 'dict:font', XObject: 'dict:xobject', ExtGState: 'dict:extgstate', ColorSpace: 'dict:colorspace', Pattern: 'dict:pattern', Shading: 'dict:shading', Properties: 'dict:properties' },
      font: { FontDescriptor: 'fontdescriptor', Encoding: 'encoding', ToUnicode: 'cmap', DescendantFonts: 'font', CharProcs: 'dict:content', Resources: 'resources' },
      cidfont: { FontDescriptor: 'fontdescriptor', CIDSystemInfo: 'cidsysteminfo', CIDToGIDMap: 'fontfile' },
      fontdescriptor: { FontFile: 'fontfile', FontFile2: 'fontfile', FontFile3: 'fontfile', CIDSet: 'fontfile', FD: 'dict:fontdescriptor', Style: 'fontstyle' },
      cmap: { UseCMap: 'cmap', CIDSystemInfo: 'cidsysteminfo', DecodeParms: 'decodeparms' },
      image: { ColorSpace: 'colorspace', Mask: 'image', SMask: 'image', DecodeParms: 'decodeparms' },
      form: { Resources: 'resources', Group: 'group', DecodeParms: 'decodeparms' },
      group: { CS: 'colorspace' },
      extgstate: { SMask: 'softmask', Font: 'font', TR: 'function', TR2: 'function', BG: 'function', BG2: 'function', UCR: 'function', UCR2: 'function', HT: 'halftone' },
      softmask: { G: 'xobject', TR: 'function' },
      pattern: { Resources: 'resources', Shading: 'shading', ExtGState: 'extgstate', DecodeParms: 'decodeparms' },
      shading: { ColorSpace: 'colorspace', Function: 'function', DecodeParms: 'decodeparms' },
      function: { Functions: 'function', DecodeParms: 'decodeparms' },
      content: { DecodeParms: 'decodeparms' },
      fontfile: { DecodeParms: 'decodeparms' },
      iccstream: { Alternate: 'colorspace', DecodeParms: 'decodeparms' },
      decodeparms: { JBIG2Globals: 'jbig2globals' },
      devicenattrs: { Colorants: 'dict:colorspace', Process: 'devicenprocess', MixingHints: 'mixinghints' },
      devicenprocess: { ColorSpace: 'colorspace' },
      mixinghints: { DotGain: 'dict:function', Solidities: 'datadict' },
      halftone: { SpotFunction: 'function', TransferFunction: 'function', DecodeParms: 'decodeparms' },
      jbig2globals: { DecodeParms: 'decodeparms' },
      lookup: { DecodeParms: 'decodeparms' },
    };
    const target = map[kind]?.[key];
    if (target === 'skip') return;
    if (!target) { this.visitData(val, `${where}/${key}`); return; }
    if (target === 'datadict') {
      // A dictionary keyed by free-form names (e.g. colorants) whose values are plain data.
      if (val.isIndirect()) this.reached.add(val.asIndirect());
      const r = val.resolve();
      if (!r.isDictionary()) { this.visitData(val, `${where}/${key}`); return; }
      r.forEach((v, k) => this.visitData(v, `${where}/${key}/${String(k)}`));
      return;
    }
    if (target.startsWith('dict:')) {
      const sub = target.slice(5);
      const r = val.resolve();
      if (val.isIndirect()) this.reached.add(val.asIndirect());
      if (!r.isDictionary()) return;
      r.forEach((v, k) => {
        if (sub === 'properties') { this.fail({ message: `${where}: marked-content property /${String(k)} remains` }); return; }
        this.visit(v, sub, `${where}/${key}/${String(k)}`);
      });
      return;
    }
    this.visit(val, target, `${where}/${key}`);
  }

  /**
   * An allowed key with no child rule holds plain data: numbers, names, strings, booleans and
   * arrays of them (/Widths, /W, /Differences, /FontBBox, /Length …). Its indirect parts are
   * reached, but a dictionary or stream found there fails, so nothing can hide under a data
   * key and skip the per-kind allowlists.
   */
  visitData(o: mupdf.PDFObject, where: string, depth = 0): void {
    if (depth > 32) { this.fail({ message: `${where}: data nested too deeply` }); return; }
    if (o.isIndirect()) {
      const num = o.asIndirect();
      if (this.seen.has(`${num}:data`)) return;
      this.seen.add(`${num}:data`);
      this.reached.add(num);
      where = `object ${num}`;
    }
    const r = o.resolve();
    if (r.isArray()) { for (let i = 0; i < r.length; i++) this.visitData(r.get(i), where, depth + 1); return; }
    if (r.isDictionary()) this.fail({ message: `${where}: dictionary or stream under a data key` });
  }
}

const ascii = (t: string) => Uint8Array.from(t, (c) => c.charCodeAt(0));
const KW_STREAM = ascii('stream'), KW_ENDSTREAM = ascii('endstream'), KW_EOF = ascii('%%EOF'), KW_PREV = ascii('/Prev');

/** Whether `pat` occurs in `b` at `at`. */
function at(b: Uint8Array, i: number, pat: Uint8Array): boolean {
  if (i + pat.length > b.length) return false;
  for (let k = 0; k < pat.length; k++) if (b[i + k] !== pat[k]) return false;
  return true;
}

/** First index ≥ `from` where `pat` occurs, or -1 (native search for the first byte). */
function find(b: Uint8Array, pat: Uint8Array, from: number): number {
  for (let i = b.indexOf(pat[0], from); i >= 0; i = b.indexOf(pat[0], i + 1)) if (at(b, i, pat)) return i;
  return -1;
}

const isWord = (c: number) => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;

/**
 * The file's syntax outside stream bodies: how many `%%EOF` markers, and whether a `/Prev`
 * key is present. One pass over the bytes, with the meaning of the former
 * `latin1(bytes).replace(/stream\r?\n[\s\S]*?endstream/g, …)` followed by `/%%EOF/g` and
 * `/\/Prev\b/` (SPEC_C C4): at a `stream` followed by `\r\n` or `\n`, everything up to
 * and including the next `endstream` is skipped; with no `endstream` after it, the scan
 * moves on one byte, as the regular expression did.
 */
export function rawScan(b: Uint8Array): { eofs: number; prev: boolean } {
  let eofs = 0, prev = false;
  let noEnd = -1; // an index from which no `endstream` follows (searches past it fail)
  const next = (byte: number, from: number) => b.indexOf(byte, from);
  let ns = next(0x73, 0), ne = next(0x25, 0), np = next(0x2f, 0); // 's', '%', '/'
  let i = 0;
  for (;;) {
    if (ns >= 0 && ns < i) ns = next(0x73, i);
    if (ne >= 0 && ne < i) ne = next(0x25, i);
    if (np >= 0 && np < i) np = next(0x2f, i);
    let c = -1;
    for (const x of [ns, ne, np]) if (x >= 0 && (c < 0 || x < c)) c = x;
    if (c < 0) break;
    i = c;
    const ch = b[i];
    if (ch === 0x73 && at(b, i, KW_STREAM)) {
      let body = -1;
      if (b[i + 6] === 0x0d && b[i + 7] === 0x0a) body = i + 8;
      else if (b[i + 6] === 0x0a) body = i + 7;
      if (body >= 0 && !(noEnd >= 0 && body >= noEnd)) {
        const end = find(b, KW_ENDSTREAM, body);
        if (end >= 0) { i = end + KW_ENDSTREAM.length; continue; }
        noEnd = body;
      }
    } else if (ch === 0x25 && at(b, i, KW_EOF)) {
      eofs++;
      i += KW_EOF.length;
      continue;
    } else if (ch === 0x2f && at(b, i, KW_PREV)) {
      const after = i + KW_PREV.length;
      if (after >= b.length || !isWord(b[after])) prev = true;
    }
    i++;
  }
  return { eofs, prev };
}

function rawStructure(bytes: Uint8Array, fail: Fail): void {
  const { eofs, prev } = rawScan(bytes);
  if (eofs !== 1) fail({ message: `Saved incrementally: ${eofs} end-of-file markers (expected 1)` });
  if (prev) fail({ message: 'Saved incrementally: a /Prev link to an earlier revision is present' });
}

export type StructureOptions = { maximum: boolean; needles: string[] };

/**
 * `parsed`: the same bytes already opened by the caller (read-only use), so a large file is not
 * copied into MuPDF's heap a second time (owner's log 2026-12-19). Left open when given.
 */
export function checkStructure(bytes: Uint8Array, opts: StructureOptions, stats?: Stats, parsed?: mupdf.PDFDocument): GateDetail[] {
  const out: GateDetail[] = [];
  const fail: Fail = (d) => { if (out.length < 200) out.push(d); };
  timeInto(stats, 'raw', () => rawStructure(bytes, fail));
  const doc = parsed ?? timeInto(stats, 'open', () => new mupdf.PDFDocument(bytes)); // MuPDF copies the bytes into its heap
  try {
    // Rule 2 (disallowed keys anywhere) and rule 5 (strings outside content streams).
    const strings: string[] = [];
    const scan = (o: mupdf.PDFObject, where: string, depth: number) => {
      if (depth > 64) return;
      if (o.isIndirect() && depth > 0) return; // indirect objects are scanned on their own
      const r = o.resolve();
      if (r.isString()) { strings.push(r.asString()); return; }
      if (r.isArray()) { for (let i = 0; i < r.length; i++) scan(r.get(i), where, depth + 1); return; }
      if (r.isDictionary()) {
        r.forEach((v, k) => {
          if (DISALLOWED.has(String(k))) fail({ message: `${where}: disallowed key /${String(k)}` });
          scan(v, where, depth + 1);
        });
      }
    };
    const all: Array<[number, mupdf.PDFObject]> = timeInto(stats, 'scan', () => {
      scan(doc.getTrailer(), 'trailer', 0);
      const objs: Array<[number, mupdf.PDFObject]> = [...allObjects(doc)];
      for (const [num, ref] of objs) scan(ref, `object ${num}`, 0);
      return objs;
    });

    // Rule 3: allowlist walk from the trailer, then unreachable objects.
    timeInto(stats, 'walk', () => {
      const w = new Walker(fail);
      const trailer = doc.getTrailer();
      trailer.forEach((v, k) => {
        const key = String(k);
        if (!ALLOW.trailer.has(key)) { fail({ message: `trailer: unexpected key /${key}` }); return; }
        if (key === 'Info') {
          if (v.isIndirect()) w.reached.add(v.asIndirect());
          v.resolve().forEach((x, ik) => {
            if (String(ik) !== 'Producer') fail({ message: `Info: key /${String(ik)} (only /Producer is allowed)` });
            else w.visitData(x, 'Info/Producer');
          });
        } else if (key === 'Root') w.visit(v, 'catalog', 'catalog');
      });
      for (const [num, ref] of all) {
        if (!w.reached.has(num)) {
          const r = ref.resolve();
          const t = nameOf(r.get('Type'));
          if (t === 'XRef' || t === 'ObjStm') continue; // file plumbing, not content
          fail({ message: `object ${num}: unreachable leftover object` });
        }
      }
    });

    // Rule 4: JPEG metadata segments.
    timeInto(stats, 'jpeg', () => {
      for (const [num, ref] of all) {
        const r = ref.resolve();
        if (!ref.isStream()) continue;
        const filters = filterNames(r.get('Filter'));
        if (!filters.includes('DCTDecode')) continue;
        if (filters.length !== 1) { fail({ message: `object ${num}: JPEG inside a filter chain cannot be inspected` }); continue; }
        const has = withStream(ref, true, jpegHasForbiddenSegments);
        if (has === null) fail({ message: `object ${num}: JPEG stream could not be parsed` });
        else if (has) fail({ message: `object ${num}: JPEG still carries EXIF/XMP/IPTC metadata` });
      }
    });

    // Rule 5: needles in any remaining string.
    timeInto(stats, 'strings', () => {
      if (opts.needles.length && strings.length) {
        const prepared = prepareTexts(strings);
        for (const n of opts.needles) {
          if (countPrepared(prepared, n).count > 0) fail({ message: 'A marked term was found in the file outside page content (metadata or another string)' });
        }
      }
    });

    // Rule 6: every font, image and form XObject used by some content stream.
    timeInto(stats, 'resources', () => unusedResources(doc, all, fail));

    if (opts.maximum) timeInto(stats, 'maximum', () => maximumRules(doc, all, fail));
  } catch (e) {
    if (e instanceof ContentSyntaxError) fail({ message: `A content stream could not be parsed: ${e.message}` });
    else throw e;
  } finally {
    if (!parsed) doc.destroy?.();
  }
  return out;
}

function unusedResources(doc: mupdf.PDFDocument, all: Array<[number, mupdf.PDFObject]>, fail: Fail): void {
  const used = new Set<number>();
  const visitedOwners = new Set<number>();
  const markUsedObj = (o: mupdf.PDFObject) => {
    if (!o.isIndirect()) return;
    const n = o.asIndirect();
    if (used.has(n)) return;
    used.add(n);
    const r = o.resolve();
    // Images: their masks. Type0 fonts: descendants. Type3: char procs. Forms: their content.
    for (const k of ['SMask', 'Mask']) { const m = r.get(k); if (m.isIndirect()) markUsedObj(m); }
    const df = r.get('DescendantFonts');
    for (let i = 0; i < df.length; i++) markUsedObj(df.get(i));
    if (nameOf(r.get('Subtype')) === 'Form') owner(streamBytes(o), r.get('Resources'), n);
    if (nameOf(r.get('Subtype')) === 'Type3') r.get('CharProcs').forEach((p) => owner(streamBytes(p), r.get('Resources'), -1));
  };
  const owner = (content: Uint8Array, res: mupdf.PDFObject, num: number) => {
    if (num > 0) { if (visitedOwners.has(num)) return; visitedOwners.add(num); }
    if (res.isNull()) return;
    const use = resourceUse(dropUnusedPaint(parseContent(content), isSoftMaskIn(res)));
    for (const cat of ['Font', 'XObject', 'ExtGState', 'Pattern', 'Shading'] as const) {
      const d = res.get(cat);
      for (const name of use[cat]) {
        const o = d.get(name);
        if (o.isNull()) continue;
        if (cat === 'ExtGState') {
          const sm = o.get('SMask');
          if (sm.isDictionary()) markUsedObj(sm.get('G'));
          const f = o.get('Font');
          if (f.isArray()) markUsedObj(f.get(0));
          continue;
        }
        if (cat === 'Pattern') {
          if (o.isIndirect() && o.isStream()) { const pn = o.asIndirect(); if (!visitedOwners.has(pn)) { visitedOwners.add(pn); owner(streamBytes(o), o.get('Resources'), -1); } }
          continue;
        }
        markUsedObj(o);
      }
    }
  };
  for (let i = 0; i < doc.countPages(); i++) {
    const p = pageObject(doc, i);
    owner(readPageContents(p), p.getInheritable('Resources'), -1);
  }
  for (const [num, ref] of all) {
    const r = ref.resolve();
    if (!r.isDictionary()) continue;
    const type = nameOf(r.get('Type'));
    const st = nameOf(r.get('Subtype'));
    const isFont = type === 'Font';
    const isImage = st === 'Image' && ref.isStream();
    const isForm = st === 'Form' && ref.isStream();
    if ((isFont || isImage || isForm) && !used.has(num)) {
      fail({ message: `object ${num}: ${isFont ? 'font' : isImage ? 'image' : 'form XObject'} is not used by any content stream` });
    }
  }
}

function maximumRules(doc: mupdf.PDFDocument, all: Array<[number, mupdf.PDFObject]>, fail: Fail): void {
  for (let i = 0; i < doc.countPages(); i++) {
    const p = pageObject(doc, i);
    const res = p.getInheritable('Resources');
    res.forEach((_v, k) => {
      if (String(k) !== 'XObject' && String(k) !== 'ProcSet') fail({ page: i, message: `page ${i + 1}: resource /${String(k)} is not allowed in Maximum mode` });
    });
    const xo = res.get('XObject');
    let count = 0;
    xo.forEach((v) => {
      count++;
      const r = v.resolve();
      if (nameOf(r.get('Subtype')) !== 'Image') fail({ page: i, message: `page ${i + 1}: XObject is not an image` });
      const f = filterNames(r.get('Filter'));
      if (f.length !== 1 || f[0] !== 'FlateDecode') fail({ page: i, message: `page ${i + 1}: page image is not Flate-encoded` });
      if (!r.get('SMask').isNull()) fail({ page: i, message: `page ${i + 1}: page image has a soft mask` });
      if (!r.get('Metadata').isNull()) fail({ page: i, message: `page ${i + 1}: page image has metadata` });
    });
    if (count !== 1) fail({ page: i, message: `page ${i + 1}: ${count} images (expected exactly 1)` });
    for (const op of parseContent(readPageContents(p))) {
      if (!IMAGE_ONLY_OPS.has(op.op)) { fail({ page: i, message: `page ${i + 1}: content operator "${op.op}" is not allowed in Maximum mode` }); break; }
    }
  }
  for (const [num, ref] of all) {
    if (nameOf(ref.resolve().get('Type')) === 'Font') fail({ message: `object ${num}: a font remains in a Maximum-mode file` });
  }
}
