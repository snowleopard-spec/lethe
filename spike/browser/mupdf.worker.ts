import * as mupdf from 'mupdf';
self.onmessage = (e) => {
  try {
    const d = new mupdf.PDFDocument(e.data as Uint8Array);
    const p = d.loadPage(0);
    const pm = p.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false, true);
    postMessage(p.toStructuredText('').asText().trim() + ' | px ' + pm.getWidth());
  } catch (err) { postMessage('ERROR ' + err); }
};
postMessage('__ready');
