// Renders public/icons/*.png from the same geometry as icon.svg, with MuPDF (no extra deps).
import fs from 'node:fs';
import * as mupdf from 'mupdf';

function icon(size, maskable) {
  const content = [
    maskable ? '0.0549 0.0549 0.0627 rg 0 0 512 512 re f' : `0.0549 0.0549 0.0627 rg ${roundRect(0, 0, 512, 512, 112)} f`,
    `q 0.929 0.929 0.937 RG 22 w ${roundRect(136, 136, 240, 240, 56)} S Q`,
    `1 0.361 0.302 rg ${roundRect(200, 234, 112, 44, 10)} f`,
  ].join('\n');
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 512, 512], 0, {}, content));
  const pm = doc.loadPage(0).toPixmap([size / 512, 0, 0, size / 512, 0, 0], mupdf.ColorSpace.DeviceRGB, true, false);
  return pm.asPNG();
}
function roundRect(x, y, w, h, r) {
  const c = r * 0.5523;
  return `${x + r} ${y} m ${x + w - r} ${y} l ${x + w - r + c} ${y} ${x + w} ${y + r - c} ${x + w} ${y + r} c ${x + w} ${y + h - r} l ${x + w} ${y + h - r + c} ${x + w - r + c} ${y + h} ${x + w - r} ${y + h} c ${x + r} ${y + h} l ${x + r - c} ${y + h} ${x} ${y + h - r + c} ${x} ${y + h - r} c ${x} ${y + r} l ${x} ${y + r - c} ${x + r - c} ${y} ${x + r} ${y} c h`;
}
fs.writeFileSync('public/icons/icon-192.png', icon(192, false));
fs.writeFileSync('public/icons/icon-512.png', icon(512, false));
fs.writeFileSync('public/icons/icon-512-maskable.png', icon(512, true));
console.log('icons written');
