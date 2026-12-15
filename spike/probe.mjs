import * as mupdf from 'mupdf';
const log=(...a)=>console.log(...a);
// Build doc by hand: Helvetica + Courier (courier only used by secret), hidden OCG, ActualText, image
const d = new mupdf.PDFDocument();
const helv = d.addSimpleFont(new mupdf.Font('Helvetica'));
const cour = d.addSimpleFont(new mupdf.Font('Courier'));
const ocg = d.addObject({ Type: 'OCG', Name: 'Hidden' });
const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0,0,40,40], false); pix.clear(200);
const img = d.addImage(new mupdf.Image(pix));
const res = d.addObject({ Font: { F1: helv, F2: cour }, XObject: { Im1: img }, Properties: { oc1: ocg } });
const content = `BT /F1 12 Tf 50 700 Td (Visible text here) Tj ET
BT /F2 12 Tf 50 680 Td (SECRET-7Q4X) Tj ET
/OC /oc1 BDC BT /F1 12 Tf 50 660 Td (HIDDEN-LAYER-SECRET) Tj ET EMC
/Span <</ActualText (ACTUAL-SECRET)>> BDC BT /F1 12 Tf 50 640 Td (xyz) Tj ET EMC
q 100 0 0 100 300 600 cm /Im1 Do Q`;
const pg = d.addPage([0,0,612,792], 0, res, content); d.insertPage(-1, pg);
d.getTrailer().get('Root').put('OCProperties', d.newDictionary());
const cat = d.getTrailer().get('Root'); const ocp = cat.get('OCProperties');
const arr = d.newArray(); arr.push(ocg); ocp.put('OCGs', arr); const D = d.newDictionary(); const off = d.newArray(); off.push(ocg); D.put('OFF', off); ocp.put('D', D);
const bytes = d.saveToBuffer('').asUint8Array().slice();
const txt = (b) => { const x = new mupdf.PDFDocument(b); return x.loadPage(0).toStructuredText('').asText().replace(/\n/g,' | '); };
log('orig text:', txt(bytes));
const s = new mupdf.PDFDocument(bytes); const sb = s.saveToBuffer('garbage=4,sanitize,compress').asUint8Array().slice();
log('sanitized text:', txt(sb));
const s2 = new mupdf.PDFDocument(sb); const p2 = s2.loadPage(0).getObject();
log('sanitized resources:', p2.get('Resources').toString().slice(0,300));
log('sanitized content:', new TextDecoder().decode(s2.loadPage(0).getObject().get('Contents').readStream().asUint8Array()).slice(0,600));

// partial glyph overlap + image blank colour
const w = new mupdf.PDFDocument(bytes); const page = w.loadPage(0);
const q = page.search('SECRET-7Q4X','')[0][0]; log('quad', q.map(n=>n.toFixed(1)).join(','));
const a = page.createAnnotation('Redact'); const midX = q[0] + (q[2]-q[0])*0.5 - 2; // ends mid-glyph
a.setRect([q[0]-1, q[1], midX, q[5]]);
const ia = page.createAnnotation('Redact'); ia.setRect([310,110,330,130]);
page.applyRedactions(true, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
const out = w.saveToBuffer('garbage=4,compress').asUint8Array().slice();
log('after partial:', txt(out));
const o = new mupdf.PDFDocument(out); const op = o.loadPage(0);
const dev = new mupdf.Device({ fillImage(im, ctm){ const pm = im.toPixmap(); const px = pm.getPixels(); const W=pm.getWidth(),n=pm.getNumberOfComponents()+pm.getAlpha(); log('image', W, pm.getHeight(), 'ctm', ctm.map(v=>+v.toFixed(1)).join(','), 'px(8,10)', [...px.slice((10*W+8)*n,(10*W+8)*n+n)], 'px(20,15)', [...px.slice((15*W+20)*n,(15*W+20)*n+n)]); } });
op.runPageContents(dev, mupdf.Matrix.identity); dev.close();
log('transform', op.getTransform().join(','), 'bounds', op.getBounds().join(','));
