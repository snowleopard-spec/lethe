import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
const port = new Worker(workerUrl, { type: 'module' });
const worker = new pdfjs.PDFWorker({ port });
self.onmessage = async (e) => {
  try {
    const pdf = await pdfjs.getDocument({ data: e.data, worker, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', isEvalSupported: false }).promise;
    const tc = await (await pdf.getPage(1)).getTextContent();
    postMessage(tc.items.map((i: any) => i.str).join(' '));
  } catch (err) { postMessage('ERROR ' + err); }
};
postMessage('__ready');
