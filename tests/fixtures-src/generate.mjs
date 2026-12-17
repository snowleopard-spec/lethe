// Generates the §10.1 fixtures into tests/fixtures/. Run: npm run fixtures
// Dev-only: uses MuPDF.js and pdf-lib (+ fontkit). Never imported by the app.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as mupdf from 'mupdf';
import { PDFDocument as LibDoc, StandardFonts } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { SECRET, W, H, IMG_SECRET_RECT, SIG, PASSWORD } from './constants.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', 'fixtures');
const require = createRequire(import.meta.url);
const TTF = fs.readFileSync(path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts', 'LiberationSans-Regular.ttf'));

fs.mkdirSync(outDir, { recursive: true });
const write = (name, bytes) => fs.writeFileSync(path.join(outDir, name), bytes);
const save = (doc, opts = 'compress') => doc.saveToBuffer(opts).asUint8Array().slice();
const esc = (s) => s.replace(/[\\()]/g, (c) => '\\' + c);

/** A one-or-more page MuPDF document from content strings. */
function mdoc(pages, extra = () => {}) {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  const ctx = { doc, helv };
  for (const p of pages) {
    const res = { Font: { F1: helv, ...(p.fonts?.(ctx) ?? {}) }, ...(p.res?.(ctx) ?? {}) };
    const obj = doc.addPage(p.box ?? [0, 0, W, H], p.rotate ?? 0, res, p.content);
    if (p.crop) obj.put('CropBox', p.crop);
    doc.insertPage(-1, obj);
  }
  extra(ctx);
  return doc;
}

const line = (x, y, s, size = 12, font = 'F1') => `BT /${font} ${size} Tf ${x} ${y} Td (${esc(s)}) Tj ET`;
const body = (secretLine = `Account holder: ${SECRET} (confidential)`) => [
  line(72, 720, 'Lethe test document'),
  line(72, 690, 'This line is ordinary and must survive.'),
  line(72, 660, secretLine),
  line(72, 630, 'Another ordinary line after the secret.'),
].join('\n');

/** Render text to an RGB pixmap (used for images, scans and thumbnails). */
function textPixmap(lines, w, h, scale = 2) {
  const d = mdoc([{ box: [0, 0, w, h], content: lines.map(([x, y, s, size]) => line(x, y, s, size ?? 12)).join('\n') }]);
  const pm = d.loadPage(0).toPixmap([scale, 0, 0, scale, 0, 0], mupdf.ColorSpace.DeviceRGB, false, false);
  return pm;
}

const fixtures = {};
const def = (file, build) => { fixtures[file] = build; };

def('01-plain.pdf', () => save(mdoc([{ content: body() }])));

async function ttfDoc(dropToUnicode) {
  const d = await LibDoc.create();
  d.registerFontkit(fontkit);
  const f = await d.embedFont(TTF, { subset: true });
  const p = d.addPage([W, H]);
  p.drawText('Embedded TrueType subset font.', { x: 72, y: 720, size: 12, font: f });
  p.drawText(`Account holder: ${SECRET} (confidential)`, { x: 72, y: 660, size: 12, font: f });
  p.drawText('Another ordinary line after the secret.', { x: 72, y: 630, size: 12, font: f });
  let bytes = await d.save();
  if (dropToUnicode) {
    const m = new mupdf.PDFDocument(bytes);
    for (let n = 1; n < m.countObjects(); n++) {
      const o = m.newIndirect(n).resolve();
      if (o.isDictionary() && o.get('Type').toString() === '/Font') o.delete('ToUnicode');
    }
    bytes = save(m, 'garbage=4,compress');
  }
  return bytes;
}
def('02-embedded-subset.pdf', () => ttfDoc(false));
def('03-no-tounicode.pdf', () => ttfDoc(true));

def('04-split-operators.pdf', () => save(mdoc([{
  content: [
    line(72, 720, 'Kerned and split text operators.'),
    `BT /F1 12 Tf 72 660 Td [(Ref: SE) -30 (CR) 20 (ET-7) -15 (Q4X) ] TJ ET`,
    `BT /F1 12 Tf 72 600 Td (Second: ) Tj ${[...SECRET].map((c) => `(${esc(c)}) Tj`).join(' ')} ET`,
    line(72, 560, 'Ordinary closing line.'),
  ].join('\n'),
}])));

def('05-ligatures.pdf', () => {
  const doc = new mupdf.PDFDocument();
  const helv = doc.addSimpleFont(new mupdf.Font('Helvetica'));
  // Standard encoding octal 256 = fi, 257 = fl
  const lig = doc.addObject({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: { Type: 'Encoding', BaseEncoding: 'StandardEncoding' } });
  const content = [
    line(72, 720, 'Ligature test.'),
    `BT /F2 12 Tf 72 660 Td (Code: SECRET-\\2567Q4X\\257ow) Tj ET`,
    line(72, 630, 'Ordinary closing line.'),
  ].join('\n');
  doc.insertPage(-1, doc.addPage([0, 0, W, H], 0, { Font: { F1: helv, F2: lig } }, content));
  return save(doc);
});

def('06-rotated.pdf', () => save(mdoc([90, 180, 270].map((r) => ({ rotate: r, content: body(`Rotated ${r}: ${SECRET} end`) })))));

def('07-cropped.pdf', () => save(mdoc([{ crop: [50, 300, 500, 760], content: body() }])));

def('08-white-text.pdf', () => save(mdoc([{
  content: [line(72, 720, 'White text test.'), `BT 1 g /F1 12 Tf 72 660 Td (${SECRET}) Tj ET`, line(72, 630, 'Visible closing line.')].join('\n'),
}])));

def('09-text-under-image.pdf', () => save(mdoc([{
  res: ({ doc }) => { const pm = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 60, 20], false); pm.clear(180); return { XObject: { Im1: doc.addImage(new mupdf.Image(pm)) } }; },
  content: [line(72, 720, 'Text hidden under an image.'), line(72, 660, SECRET), 'q 120 0 0 30 66 652 cm /Im1 Do Q', line(72, 600, 'Ordinary closing line.')].join('\n'),
}])));

def('10-scan-ocr.pdf', () => {
  const lines = [[72, 720, 'Scanned letter'], [72, 690, 'This line is ordinary and must survive.'], [72, 660, `Account holder: ${SECRET}`], [72, 630, 'Another ordinary line.']];
  const pm = textPixmap(lines, W, H, 1.5);
  return save(mdoc([{
    res: ({ doc }) => ({ XObject: { Scan: doc.addImage(new mupdf.Image(pm)) } }),
    content: [`q ${W} 0 0 ${H} 0 0 cm /Scan Do Q`, ...lines.map(([x, y, s]) => line(x, y, s))].join('\n').replace(/BT /g, 'BT 3 Tr '),
  }]));
});

def('11-secret-in-image.pdf', () => {
  const r = IMG_SECRET_RECT; // user space x, y, w, h
  const pm = textPixmap([[6, 8, SECRET, 14]], r.w, r.h, 3);
  return save(mdoc([{
    res: ({ doc }) => ({ XObject: { Im1: doc.addImage(new mupdf.Image(pm)) } }),
    content: [line(72, 720, 'A secret that exists only as pixels.'), `q ${r.w} 0 0 ${r.h} ${r.x} ${r.y} cm /Im1 Do Q`, line(72, 560, 'Ordinary closing line.')].join('\n'),
  }]));
});

async function formDoc() {
  const d = await LibDoc.create();
  const p = d.addPage([W, H]);
  const f = await d.embedFont(StandardFonts.Helvetica);
  p.drawText('Application form', { x: 72, y: 720, size: 12, font: f });
  p.drawText('Account number:', { x: 72, y: 664, size: 12, font: f });
  const tf = d.getForm().createTextField('account');
  tf.setText(SECRET);
  tf.addToPage(p, { x: 180, y: 655, width: 160, height: 22, font: f });
  p.drawText('Ordinary closing line.', { x: 72, y: 600, size: 12, font: f });
  return d;
}
def('12-form-field.pdf', async () => (await formDoc()).save());

def('13-comment.pdf', () => {
  const doc = mdoc([{ content: body('Reviewer: Jane Decoy-Name') }]);
  const page = doc.loadPage(0);
  const a = page.createAnnotation('Text');
  a.setRect([300, 100, 320, 120]);
  a.setContents(`Comment that mentions ${SECRET}`);
  a.update();
  return save(doc);
});

def('14-metadata.pdf', () => {
  const doc = mdoc([{ content: body() }]);
  doc.setMetaData('info:Title', `Report on ${SECRET}`);
  doc.setMetaData('info:Author', SECRET);
  const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${SECRET}</dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
  const root = doc.getTrailer().get('Root');
  root.put('Metadata', doc.addRawStream(xmp, { Type: 'Metadata', Subtype: 'XML' }));
  return save(doc, '');
});

def('15-bookmark.pdf', () => {
  const doc = mdoc([{ content: body('Reviewer: Jane Decoy-Name') }]);
  const root = doc.getTrailer().get('Root');
  const outlines = doc.addObject({ Type: 'Outlines', Count: 1 });
  const dest = doc.newArray(); dest.push(doc.findPage(0)); dest.push(doc.newName('Fit'));
  const item = doc.addObject({ Title: doc.newString(`Section about ${SECRET}`), Parent: outlines, Dest: dest });
  outlines.put('First', item); outlines.put('Last', item);
  root.put('Outlines', outlines);
  return save(doc);
});

def('16-attachment.pdf', async () => {
  const d = await LibDoc.load(save(mdoc([{ content: body('Reviewer: Jane Decoy-Name') }])));
  await d.attach(new TextEncoder().encode(`attached file containing ${SECRET}\n`), 'notes.txt', { mimeType: 'text/plain', description: `About ${SECRET}` });
  return d.save({ useObjectStreams: false });
});

def('17-thumbnail.pdf', () => {
  const doc = mdoc([{ content: body() }]);
  const pm = textPixmap([[10, 40, SECRET, 14]], 120, 60, 1);
  const thumb = doc.addImage(new mupdf.Image(pm));
  doc.loadPage(0).getObject().put('Thumb', thumb);
  return save(doc);
});

function jpegWithExif() {
  const pm = textPixmap([[6, 14, 'photo', 12]], 80, 30, 2);
  const jpg = pm.asJPEG(90);
  const payload = new TextEncoder().encode(`Exif\0\0ImageDescription=${SECRET}`);
  const len = payload.length + 2;
  const app1 = new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...payload]);
  const com = new TextEncoder().encode(`comment ${SECRET}`);
  const comSeg = new Uint8Array([0xff, 0xfe, (com.length + 2) >> 8, (com.length + 2) & 0xff, ...com]);
  const out = new Uint8Array(jpg.length + app1.length + comSeg.length);
  out.set(jpg.subarray(0, 2), 0);
  out.set(app1, 2);
  out.set(comSeg, 2 + app1.length);
  out.set(jpg.subarray(2), 2 + app1.length + comSeg.length);
  return { jpg: out, w: pm.getWidth(), h: pm.getHeight() };
}
def('18-jpeg-exif.pdf', () => {
  const { jpg, w, h } = jpegWithExif();
  return save(mdoc([{
    res: ({ doc }) => ({ XObject: { Im1: doc.addRawStream(jpg, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' }) } }),
    content: [body('Reviewer: Jane Decoy-Name'), 'q 160 0 0 60 72 400 cm /Im1 Do Q'].join('\n'),
  }]));
});

def('19-hidden-layer.pdf', () => {
  let ocg;
  const doc = mdoc([{
    res: ({ doc: d }) => { ocg = d.addObject({ Type: 'OCG', Name: 'Hidden' }); return { Properties: { oc1: ocg } }; },
    content: [body('Reviewer: Jane Decoy-Name'), `/OC /oc1 BDC ${line(72, 500, `Hidden layer: ${SECRET}`)} EMC`].join('\n'),
  }]);
  const root = doc.getTrailer().get('Root');
  const ocgs = doc.newArray(); ocgs.push(ocg);
  const off = doc.newArray(); off.push(ocg);
  const D = doc.newDictionary(); D.put('OFF', off);
  const ocp = doc.newDictionary(); ocp.put('OCGs', ocgs); ocp.put('D', D);
  root.put('OCProperties', ocp);
  return save(doc);
});

def('20-incremental.pdf', () => {
  const base = save(mdoc([{ content: body() }]), '');
  const doc = new mupdf.PDFDocument(base);
  const page = doc.loadPage(0).getObject();
  page.put('Contents', doc.addStream(body('Reviewer: Jane Decoy-Name'), {}));
  return save(doc, 'incremental');
});

def('21-partial-glyph.pdf', () => save(mdoc([{ content: body() }])));
def('22-duplicate.pdf', () => save(mdoc([{ content: [body(), line(72, 560, `Again: ${SECRET} appears here.`)].join('\n') }])));

def('23-tight-lines.pdf', () => save(mdoc([{
  content: [line(72, 720, 'Tight leading below.'), `BT /F1 12 Tf 72 660 Td 10 TL (Upper line stays intact here) Tj T* (Middle: ${SECRET} gone) Tj T* (Lower line stays intact here) Tj ET`].join('\n'),
}])));

def('24-vector-signature.pdf', () => {
  const s = SIG; // user-space origin of the signature drawing
  const curve = `${s.x} ${s.y} m ${s.x + 20} ${s.y + 40} ${s.x + 40} ${s.y - 20} ${s.x + 60} ${s.y + 10} c ${s.x + 80} ${s.y + 40} ${s.x + 100} ${s.y - 10} ${s.x + 140} ${s.y + 20} c S`;
  return save(mdoc([{ content: [body('Signed below by the landlord.'), `q 0 0 0.5 RG 2 w ${curve} Q`, line(72, s.y - 40, 'Ordinary closing line.')].join('\n') }]));
});

def('25-background-rules.pdf', () => save(mdoc([{
  content: [
    `q 0.96 0.96 0.9 rg 0 0 ${W} ${H} re f Q`,
    'q 0 G 0.75 w 60 640 m 552 640 l S 60 680 m 552 680 l S 60 640 m 60 680 l S 300 640 m 300 680 l S 552 640 m 552 680 l S Q',
    'q 0.4 G 0.5 w 70 655 m 290 655 l S Q',
    line(72, 720, 'Table with rules and a page background.'),
    line(72, 656, `${SECRET}`),
    line(310, 656, 'Unmarked cell'),
    line(72, 600, 'Ordinary closing line.'),
  ].join('\n'),
}])));

def('26-encrypted.pdf', async () => {
  const d = await formDoc();
  const p = d.getPage(0);
  p.drawText(`Page text: ${SECRET}`, { x: 72, y: 560, size: 12, font: await d.embedFont(StandardFonts.Helvetica) });
  const m = new mupdf.PDFDocument(await d.save());
  return save(m, `encrypt=aes-256,user-password=${PASSWORD},owner-password=${PASSWORD}-owner`);
});

def('27-font-only-secret.pdf', () => save(mdoc([{
  fonts: ({ doc }) => ({ F2: doc.addSimpleFont(new mupdf.Font('Courier')) }),
  content: [line(72, 720, 'Only the secret uses Courier.'), line(72, 660, SECRET, 12, 'F2'), line(72, 630, 'Ordinary closing line.')].join('\n'),
}])));

// 28–30: indirect objects under data keys and typed sub-dictionaries (Check C walk, see NOTES.md).
def('28-indirect-widths.pdf', () => save(mdoc([{
  fonts: ({ doc }) => {
    const font = new mupdf.Font('Times-Roman');
    const ref = doc.addSimpleFont(font);
    const f = ref.resolve();
    const w = doc.newArray();
    for (let c = 32; c <= 126; c++) w.push(Math.round(font.advanceGlyph(font.encodeCharacter(c)) * 1000));
    f.put('FirstChar', 32);
    f.put('LastChar', 126);
    f.put('Widths', doc.addObject(w)); // indirect, as Word, pdfTeX and print-to-PDF often write it
    return { F2: ref };
  },
  content: [line(72, 720, 'Simple font with an indirect width table.'), line(72, 660, `Account holder: ${SECRET} (confidential)`, 12, 'F2'), line(72, 630, 'Another ordinary line after the secret.', 12, 'F2')].join('\n'),
}]), 'garbage=4,compress'));

def('29-cid-font.pdf', () => {
  const font = new mupdf.Font('LiberationSans', TTF);
  const hex = (s) => '<' + [...s].map((c) => font.encodeCharacter(c).toString(16).padStart(4, '0')).join('') + '>';
  return save(mdoc([{
    fonts: ({ doc }) => ({ F2: doc.addFont(font) }), // CID font; MuPDF writes /W as an indirect object
    // The CID font carries the surviving text, so it (and its indirect /W) stays in the output.
    // The secret itself is in Helvetica: MuPDF's generated ToUnicode for this font maps the
    // hyphen glyph to U+00AD, which normalisation drops, so the needle could not match there.
    content: [
      `BT /F2 12 Tf 72 720 Td ${hex('Embedded CID font as MuPDF writes it.')} Tj ET`,
      `BT /F2 12 Tf 72 690 Td ${hex('This line is ordinary and must survive.')} Tj ET`,
      line(72, 660, `Account holder: ${SECRET} (confidential)`),
      `BT /F2 12 Tf 72 630 Td ${hex('Another ordinary line after the secret.')} Tj ET`,
    ].join('\n'),
  }]), 'garbage=4,compress');
});

def('30-devicen-process.pdf', () => save(mdoc([{
  res: ({ doc }) => {
    const tint = doc.addObject({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0.6, 1, 0], N: 1 });
    const attrs = {
      Subtype: 'DeviceN',
      Process: doc.addObject({ ColorSpace: doc.addObject(doc.newName('DeviceCMYK')), Components: ['Cyan', 'Magenta', 'Yellow', 'Black'] }),
      MixingHints: { Solidities: { Spot: 0.5 }, PrintingOrder: ['Spot'] },
    };
    return { ColorSpace: { CS1: doc.addObject([doc.newName('DeviceN'), [doc.newName('Spot')], doc.newName('DeviceCMYK'), tint, attrs]) } };
  },
  content: ['q /CS1 cs 1 scn 60 540 200 40 re f Q', body()].join('\n'),
}]), 'garbage=4,compress'));

// MuPDF TJ-shift bugs (NOTES.md): the secret sits inside a kerned TJ string with more
// text after it on the same line, as Word and most layout programs write text.
const tjLine = (x, y, ops = '') => `BT /F1 12 Tf ${ops} ${x} ${y} Td [(Account holder: ${SECRET} \\(confi) -15 (dential\\) and the rest of this line ) -30 (must not move.)] TJ ET`;
def('31-tj-kerning.pdf', () => save(mdoc([{
  content: [line(72, 720, 'Kerned text in a TJ array.'), tjLine(72, 690), line(72, 660, 'Another ordinary line after the secret.')].join('\n'),
}]), 'garbage=4,compress'));

def('32-tj-scaled.pdf', () => save(mdoc([{
  content: [line(72, 720, 'Kerned text with horizontal scaling and spacing.'), tjLine(72, 690, '88 Tz 0.3 Tc 1.5 Tw'), line(72, 660, 'Another ordinary line after the secret.')].join('\n'),
}]), 'garbage=4,compress'));

def('33-tj-cid.pdf', () => {
  const font = new mupdf.Font('LiberationSans', TTF);
  const hex = (s) => '<' + [...s].map((c) => font.encodeCharacter(c).toString(16).padStart(4, '0')).join('') + '>';
  return save(mdoc([{
    fonts: ({ doc }) => ({ F2: doc.addFont(font) }),
    // A two-byte (Identity-H) font in a TJ array: the word MIDDLE is marked and the rest
    // of the line must not move.
    content: [
      line(72, 720, 'Two-byte font in a TJ array.'),
      `BT /F2 12 Tf 72 690 Td [${hex('Left part ')} -20 ${hex('MIDDLE')} ${hex(' right part that must not move.')}] TJ ET`,
      line(72, 660, 'Another ordinary line after it.'),
    ].join('\n'),
  }]), 'garbage=4,compress');
});

// A4 in exact points (595.276 × 841.89, as Word writes it), the secret near the bottom
// right: PDFium's binding floors the page size, which once made check B1 fail on the
// black box's edge pixels (owner's log, 2026-12-17).
def('34-a4-edges.pdf', () => save(mdoc([{
  box: [0, 0, 595.276, 841.89],
  content: [line(72, 790, 'A4 page, secret near the bottom right.'), line(300, 60, `Ref ${SECRET} (confidential) end`), line(72, 40, 'Last ordinary line.')].join('\n'),
}]), 'garbage=4,compress'));

for (const [file, build] of Object.entries(fixtures)) {
  write(file, await build());
}
console.log(`wrote ${Object.keys(fixtures).length} fixtures to ${path.relative(process.cwd(), outDir)}`);
