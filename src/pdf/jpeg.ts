// JPEG marker-segment handling for §6.4 (strip) and Check C rule 4.

import type { PDFObject } from 'mupdf';

/** Segments removed: APP1 (EXIF/XMP), APP3–APP13 (incl. APP13 IPTC), APP15, COM. Kept: APP0 JFIF, APP2 ICC, APP14 Adobe. */
const DROP = (m: number) => m === 0xe1 || (m >= 0xe3 && m <= 0xed) || m === 0xef || m === 0xfe;

export type Segment = { marker: number; start: number; end: number };

/** Header segments up to (not including) SOS. Returns null if the data is not a parsable JPEG. */
export function jpegSegments(b: Uint8Array): Segment[] | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const segs: Segment[] = [];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    let m = b[i + 1];
    while (m === 0xff && i + 2 < b.length) { i++; m = b[i + 1]; } // fill bytes
    if (m === 0xda || m === 0xd9) return segs; // SOS / EOI: header done
    if (m >= 0xd0 && m <= 0xd7) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) return null;
    segs.push({ marker: m, start: i, end: i + 2 + len });
    i += 2 + len;
  }
  return null;
}

export function stripJpegMetadata(b: Uint8Array): Uint8Array {
  const segs = jpegSegments(b);
  if (!segs || !segs.some((s) => DROP(s.marker))) return b;
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let pos = 2;
  for (const s of segs) {
    if (DROP(s.marker)) { parts.push(b.subarray(pos, s.start)); pos = s.end; }
  }
  parts.push(b.subarray(pos));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Check C rule 4: APP1 or APP13 present? */
export function jpegHasForbiddenSegments(b: Uint8Array): boolean | null {
  const segs = jpegSegments(b);
  if (!segs) return null;
  return segs.some((s) => s.marker === 0xe1 || s.marker === 0xed);
}

export function filterNames(f: PDFObject): string[] {
  const r = f.resolve();
  if (r.isName()) return [r.asName()];
  if (r.isArray()) {
    const out: string[] = [];
    for (let i = 0; i < r.length; i++) { const e = r.get(i).resolve(); if (e.isName()) out.push(e.asName()); }
    return out;
  }
  return [];
}

export function isDctOnly(f: PDFObject): boolean {
  const n = filterNames(f);
  return n.length === 1 && n[0] === 'DCTDecode';
}
