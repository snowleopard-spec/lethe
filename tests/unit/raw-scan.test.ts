// SPEC_C C4: Check C's byte scanner must equal the old string + regular-expression version.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { mupdf, save } from '../../src/engines/mupdf/util';
import { rawScan } from '../../src/engines/mupdf/structure';
import { bytesToLatin1 } from '../../src/pdf/content';

// ---- reference: as it was before SPEC_C C4 ----
function oldRawScan(bytes: Uint8Array): { eofs: number; prev: boolean } {
  const s = bytesToLatin1(bytes).replace(/stream\r?\n[\s\S]*?endstream/g, 'stream endstream');
  return { eofs: s.match(/%%EOF/g)?.length ?? 0, prev: /\/Prev\b/.test(s) };
}

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const FIX = path.resolve('tests/fixtures');

describe('rawScan equals the old regular expressions (SPEC_C C4)', () => {
  for (const f of fs.readdirSync(FIX).filter((x) => x.endsWith('.pdf')).sort()) {
    it(f, () => {
      const b = new Uint8Array(fs.readFileSync(path.join(FIX, f)));
      expect(rawScan(b)).toEqual(oldRawScan(b));
      const d = new mupdf.PDFDocument(b);
      if (!d.needsPassword()) {
        const out = save(d, 'garbage=4,compress,encrypt=none');
        expect(rawScan(out)).toEqual(oldRawScan(out));
      }
      d.destroy?.();
    });
  }

  it('20-incremental.pdf: two %%EOF and a /Prev', () => {
    const b = new Uint8Array(fs.readFileSync(path.join(FIX, '20-incremental.pdf')));
    expect(rawScan(b)).toEqual({ eofs: 2, prev: true });
  });

  const cases: Record<string, string> = {
    'markers inside a stream body are ignored': 'obj stream\n%%EOF /Prev 3\nendstream\n%%EOF',
    'stream with no endstream': 'a stream\n%%EOF /Prev 1 %%EOF',
    'endstream followed by a newline and more objects': 'stream\r\nxx endstream\n%%EOF /Prev 9 endstream\n%%EOF',
    '/PrevX is not a match': '/PrevX 1 /Prev_ /Prev9 %%EOF',
    '/Prev as the last bytes': '%%EOF /Prev',
    '/Prev before a delimiter': '%%EOF/Prev/Size',
    'stream with \\r alone is not a stream start': 'stream\r%%EOF endstream %%EOF',
    'empty body': 'stream\nendstream%%EOF',
    'overlapping %': '%%%EOF%%EOF',
    'latin1 after /Prev': '/Prev\u00e9 %%EOF',
    'nothing': '',
  };
  for (const [name, s] of Object.entries(cases)) {
    it(name, () => expect(rawScan(bytes(s))).toEqual(oldRawScan(bytes(s))));
  }

  it('random token soup', () => {
    const tokens = ['stream', 'endstream', '\r', '\n', '\r\n', '%%EOF', '%', '%%', 'EOF', '/Prev', '/PrevX', '/', 'Prev', 's', 'e', ' ', 'x', '\u00ff', '0'];
    let seed = 3;
    const r = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    for (let n = 0; n < 3000; n++) {
      let s = '';
      const len = Math.floor(r() * 30);
      for (let k = 0; k < len; k++) s += tokens[Math.floor(r() * tokens.length)];
      expect(rawScan(bytes(s)), JSON.stringify(s)).toEqual(oldRawScan(bytes(s)));
    }
  });
});
