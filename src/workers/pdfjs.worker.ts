import * as pdfjs from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { expose } from './rpc';
import { PdfjsEngine } from '../engines/pdfjs';

// pdf.js needs its own nested worker; without an explicit port it falls back to a "fake
// worker" that takes over this worker's message channel (NOTES.md, Phase 0).
expose(() => {
  const port = new Worker(pdfWorkerUrl, { type: 'module' });
  const worker = pdfjs.PDFWorker.create({ port });
  const base = self.location.origin + import.meta.env.BASE_URL;
  return new PdfjsEngine(pdfjs, { cMapUrl: base + 'pdfjs/cmaps/', standardFontDataUrl: base + 'pdfjs/standard_fonts/', worker, useWorkerFetch: true });
  // useWorkerFetch: pdf.js's own font/CMap loader on this side uses `document`, which a worker lacks.
});
