import * as mupdf from 'mupdf';
import { PDFDocument as LibDoc, StandardFonts, rgb } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import fs from 'node:fs';

const log = (k, v) => console.log(k.padEnd(28), v);

// --- fixture: text + filled form field + RGB image
const d = await LibDoc.create();
const p = d.addPage([400, 300]);
const f = await d.embedFont(StandardFonts.Helvetica);
p.drawText('Hello SECRET-7Q4X world', { x: 40, y: 250, size: 14, font: f });
const tf = d.getForm().createTextField('acct'); tf.setText('FORM-SECRET-99'); tf.addToPage(p, { x: 40, y: 180, width: 200, height: 24 });
p.drawSvgPath('M 40 120 C 80 60, 120 160, 160 100', { borderColor: rgb(0,0,0), borderWidth: 2 });
const src = new Uint8Array(await d.save());

// --- MuPDF: bake, save working copy
const doc = new mupdf.PDFDocument(src);
doc.bake(true, true);
const working = doc.saveToBuffer('garbage=4,compress').asUint8Array().slice();
log('bake + save', working.length + ' bytes');

// structured text: words
const w = new mupdf.PDFDocument(working);
const page = w.loadPage(0);
log('mupdf text', JSON.stringify(page.toStructuredText('preserve-whitespace').asText().trim()));
const hits = page.search('SECRET-7Q4X', '');
log('search quads', JSON.stringify(hits[0]?.[0]?.map(n=>+n.toFixed(1))));

// tracing device
let paths = 0, curves = 0;
const dev = new mupdf.Device({
  fillPath(path) { paths++; path.walk({ curveTo(){curves++;} }); },
  strokePath(path) { paths++; path.walk({ curveTo(){curves++;} }); },
});
page.runPageContents(dev, mupdf.Matrix.identity); dev.close();
log('trace device', `paths=${paths} curves=${curves}`);

// redact
const annot = page.createAnnotation('Redact');
const q = hits[0][0];
annot.setQuadPoints([q]);
annot.setRect([Math.min(q[0],q[4]), Math.min(q[1],q[5]), Math.max(q[2],q[6]), Math.max(q[3],q[7])]);
page.applyRedactions(true, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
const out = w.saveToBuffer('garbage=4,compress,clean').asUint8Array().slice();
const o = new mupdf.PDFDocument(out);
log('mupdf after', JSON.stringify(o.loadPage(0).toStructuredText().asText().trim()));

// pdf.js in Node
async function pdfjsText(bytes) {
  const pdf = await getDocument({ data: bytes.slice(), standardFontDataUrl: 'node_modules/pdfjs-dist/standard_fonts/', cMapUrl: 'node_modules/pdfjs-dist/cmaps/', cMapPacked: true, verbosity: 0 }).promise;
  let s = ''; for (let i = 1; i <= pdf.numPages; i++) { const tc = await (await pdf.getPage(i)).getTextContent(); s += tc.items.map(i=>i.str).join(' '); }
  return s;
}
log('pdfjs working', JSON.stringify(await pdfjsText(working)));
log('pdfjs output', JSON.stringify(await pdfjsText(out)));

// PDFium in Node
const lib = await PDFiumLibrary.init({ wasmBinary: fs.readFileSync('node_modules/@hyzyla/pdfium/dist/pdfium.wasm') });
for (const [n, b] of [['working', working], ['output', out]]) {
  const pd = await lib.loadDocument(b);
  log('pdfium ' + n, JSON.stringify([...pd.pages()].map(p=>p.getText()).join(' ')));
  pd.destroy();
}
const pd = await lib.loadDocument(out);
const r = await pd.getPage(0).render({ scale: 1, render: 'bitmap' });
log('pdfium render', `${r.width}x${r.height} ${r.data.length} bytes`);
pd.destroy();

// image decode from file (B2), and build a fresh doc from pixmaps (6.6)
const pm = o.loadPage(0).toPixmap(mupdf.Matrix.scale(200/72, 200/72), mupdf.ColorSpace.DeviceRGB, false, false);
const img = new mupdf.Image(pm);
const nd = new mupdf.PDFDocument();
const ref = nd.addImage(img);
const res = nd.addObject({ XObject: { Im0: ref } });
const pw = 400, ph = 300;
nd.insertPage(-1, nd.addPage([0,0,pw,ph], 0, res, `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`));
const raster = nd.saveToBuffer('garbage=4,compress').asUint8Array().slice();
const rd = new mupdf.PDFDocument(raster);
const xobj = rd.loadPage(0).getObject().get('Resources').get('XObject').get('Im0');
const dec = rd.loadImage(xobj).toPixmap();
log('raster doc', `${raster.length} bytes, image ${dec.getWidth()}x${dec.getHeight()} filter=${xobj.get('Filter')}`);
log('raster text (mupdf)', JSON.stringify(rd.loadPage(0).toStructuredText().asText().trim()));
