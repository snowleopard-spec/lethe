import { PDFiumLibrary } from '@hyzyla/pdfium';
import wasmUrl from '@hyzyla/pdfium/pdfium.wasm?url';
self.onmessage = async (e) => {
  try {
    const lib = await PDFiumLibrary.init({ wasmUrl });
    const d = await lib.loadDocument(e.data);
    postMessage(d.getPage(0).getText());
  } catch (err) { postMessage('ERROR ' + err); }
};
postMessage('__ready');
