import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { nodeEngines } from '../../src/engines/node';
import { openDocument, redactAndVerify, type RunOptions } from '../../src/pipeline/run';
import type { Mark, PdfRect, PageInfo, GateResult } from '../../src/model/types';
import { invert, transformQuad, quadBBox, rectToQuad, normRect } from '../../src/model/geometry';
import { countInTexts, normalise } from '../../src/model/normalise';
import { bytesToLatin1 } from '../../src/pdf/content';

export const FIXTURES = path.join(__dirname, '..', 'fixtures');
export const fixture = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));

let seq = 0;
const id = () => `m${++seq}`;

export type MarkSpec =
  | { find: string; which?: number[] }
  | { findArea: string; pad?: number; trimRight?: number; which?: number }
  | { area: PdfRect; page?: number; space?: 'page' | 'user' }
  | { line: number; page?: number; as: 'text' | 'area' };

export async function openSession(file: string | Uint8Array, password?: string) {
  const engines = await nodeEngines();
  const original = typeof file === 'string' ? fixture(file) : file;
  const r = await openDocument(engines, original, password);
  if (!r.ok) throw new Error('could not open ' + file);
  const infos: PageInfo[] = await engines.mupdf.pageInfos('working');
  return { engines, original, working: r.working, info: r.info, infos };
}

export type Session = Awaited<ReturnType<typeof openSession>>;

function userRectFromPage(info: PageInfo, r: PdfRect): PdfRect {
  return normRect((() => { const b = quadBBox(transformQuad(invert(info.transform), rectToQuad(r))); return b; })());
}

export async function marksFrom(s: Session, specs: MarkSpec[]): Promise<Mark[]> {
  const marks: Mark[] = [];
  for (const spec of specs) {
    if ('find' in spec) {
      const hits = await s.engines.mupdf.findAll('working', spec.find);
      if (!hits.length) throw new Error(`"${spec.find}" not found`);
      const pick = spec.which ? spec.which.map((i) => hits[i]) : hits;
      for (const h of pick) marks.push({ id: id(), kind: 'text', page: h.page, quads: h.quads, text: h.text });
    } else if ('findArea' in spec) {
      const hits = await s.engines.mupdf.findAll('working', spec.findArea);
      if (!hits.length) throw new Error(`"${spec.findArea}" not found`);
      const h = hits[spec.which ?? 0];
      const info = s.infos[h.page];
      // to page space, pad, back to user space
      let r = quadBBox(transformQuad(info.transform, h.quads[0]));
      const pad = spec.pad ?? 2;
      r = { x0: r.x0 - pad, y0: r.y0 - pad, x1: r.x1 + pad - (spec.trimRight ?? 0), y1: r.y1 + pad };
      marks.push({ id: id(), kind: 'area', page: h.page, rect: userRectFromPage(info, r) });
    } else if ('area' in spec) {
      const page = spec.page ?? 0;
      const rect = spec.space === 'user' ? normRect(spec.area) : userRectFromPage(s.infos[page], spec.area);
      marks.push({ id: id(), kind: 'area', page, rect });
    } else {
      const page = spec.page ?? 0;
      const words = (await s.engines.mupdf.words('working', page)).filter((w) => w.line === spec.line);
      if (!words.length) throw new Error(`no words on line ${spec.line}`);
      const a = words[0].quad, b = words[words.length - 1].quad;
      const pq: [number, number, number, number, number, number, number, number] = [a[0], a[1], b[2], b[3], a[4], a[5], b[6], b[7]];
      const info = s.infos[page];
      if (spec.as === 'text') {
        marks.push({ id: id(), kind: 'text', page, quads: [transformQuad(invert(info.transform), pq)], text: words.map((w) => w.text).join(' ') });
      } else {
        const r = quadBBox(pq);
        marks.push({ id: id(), kind: 'area', page, rect: userRectFromPage(info, { x0: r.x0 - 2, y0: r.y0 - 2, x1: r.x1 + 2, y1: r.y1 + 2 }) });
      }
    }
  }
  return marks;
}

export async function run(s: Session, marks: Mark[], opts: Partial<RunOptions> = {}) {
  return redactAndVerify(s.engines, marks, { mode: 'normal', dpi: 200, ...opts });
}

/** Occurrences of the secret in the output per engine, in raw bytes and in decompressed bytes. */
export async function secretCounts(s: Session, output: Uint8Array, secret: string) {
  const needle = normalise(secret);
  const out: Record<string, number> = {};
  for (const e of ['mupdf', 'pdfjs', 'pdfium'] as const) {
    await s.engines[e].load('probe', output.slice());
    out[e] = countInTexts(await s.engines[e].pageTexts('probe'), needle);
    await s.engines[e].unload('probe');
  }
  const d = new mupdf.PDFDocument(output.slice());
  const dec = d.saveToBuffer('decompress').asUint8Array().slice();
  const utf16 = (str: string) => [...str].map((c) => '\0' + c).join('');
  const raw = bytesToLatin1(output), decs = bytesToLatin1(dec);
  out.raw = raw.split(secret).length - 1 + (raw.split(utf16(secret)).length - 1);
  out.decompressed = decs.split(secret).length - 1 + (decs.split(utf16(secret)).length - 1);
  return out;
}

export function failures(g: GateResult): string {
  return g.checks.filter((c) => !c.passed).map((c) => `${c.id}: ${c.details.map((d) => d.message).join(' | ')}`).join('\n');
}
