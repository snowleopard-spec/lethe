// Node construction of the three engines (test suite and fixture scripts).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import { MupdfEngine } from './mupdf/engine';
import { PdfjsEngine } from './pdfjs';
import { PdfiumEngine } from './pdfium';
import { local } from '../workers/remote';
import type { Engines } from '../pipeline/engines';

const require = createRequire(import.meta.url);
const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
let pdfium: Promise<PDFiumLibrary> | undefined;

export async function nodeEngines(): Promise<Engines & { raw: { mupdf: MupdfEngine } }> {
  pdfium ??= PDFiumLibrary.init({ wasmBinary: fs.readFileSync(require.resolve('@hyzyla/pdfium/pdfium.wasm')) });
  const mupdf = new MupdfEngine();
  return {
    mupdf: local(mupdf),
    pdfjs: local(new PdfjsEngine(pdfjs, { cMapUrl: path.join(pdfjsDir, 'cmaps') + '/', standardFontDataUrl: path.join(pdfjsDir, 'standard_fonts') + '/' })),
    pdfium: local(new PdfiumEngine(await pdfium)),
    raw: { mupdf },
  };
}
