// SPEC_C C3: missingChars with nested maps must equal the old string-keyed version.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { mupdf, pageChars } from '../../src/engines/mupdf/util';
import { missingChars } from '../../src/engines/mupdf/checks';
import { quadCenter } from '../../src/model/geometry';
import type { Char, PdfQuad } from '../../src/model/types';

// ---- reference: as it was before SPEC_C C3 ----
function charKey(c: Char): string {
  const [x, y] = quadCenter(c.quad);
  return `${c.c}|${Math.round(x * 2)}|${Math.round(y * 2)}`;
}
function oldMissingChars(before: Char[], after: Char[]): number[] {
  const pool = new Map<string, number>();
  for (const c of after) {
    const [x, y] = quadCenter(c.quad);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const k = `${c.c}|${Math.round(x * 2) + dx}|${Math.round(y * 2) + dy}`;
      pool.set(k, (pool.get(k) ?? 0) + 1);
    }
  }
  const missing: number[] = [];
  for (let i = 0; i < before.length; i++) {
    if (/\s/.test(before[i].c)) continue;
    const k = charKey(before[i]);
    const n = pool.get(k) ?? 0;
    if (n > 0) pool.set(k, n - 1);
    else missing.push(i);
  }
  return missing;
}

function rng(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
}
const move = (c: Char, dx: number, dy: number): Char => ({ ...c, quad: c.quad.map((v, i) => v + (i % 2 ? dy : dx)) as PdfQuad });

const FIX = path.resolve('tests/fixtures');
function allChars(): Array<{ file: string; chars: Char[] }> {
  const out: Array<{ file: string; chars: Char[] }> = [];
  for (const f of fs.readdirSync(FIX).filter((x) => x.endsWith('.pdf')).sort()) {
    const doc = new mupdf.PDFDocument(new Uint8Array(fs.readFileSync(path.join(FIX, f))));
    if (doc.needsPassword()) { doc.destroy?.(); continue; }
    for (let i = 0; i < doc.countPages(); i++) out.push({ file: `${f} p${i + 1}`, chars: pageChars(doc, i) });
    doc.destroy?.();
  }
  return out;
}

describe('missingChars equals the old version (SPEC_C C3)', () => {
  let seed = 7;
  for (const { file, chars } of allChars()) {
    it(file, () => {
      const r = rng(seed++);
      expect(missingChars(chars, chars)).toEqual(oldMissingChars(chars, chars));
      // Moved by up to ±1.6 pt, some removed, some duplicated, in a shuffled order.
      const after: Char[] = [];
      for (const c of chars) {
        const p = r();
        if (p < 0.15) continue;
        after.push(move(c, (r() - 0.5) * 3.2, (r() - 0.5) * 3.2));
        if (p > 0.95) after.push(c);
      }
      after.sort(() => r() - 0.5);
      expect(missingChars(chars, after)).toEqual(oldMissingChars(chars, after));
      expect(missingChars(after, chars)).toEqual(oldMissingChars(after, chars));
    });
  }

  it('-0, NaN, huge and repeated coordinates', () => {
    const q = (x: number, y: number): PdfQuad => [x, y, x, y, x, y, x, y];
    const before: Char[] = [
      { c: 'a', quad: q(-0.1, -0.1), line: 0 }, { c: 'a', quad: q(0.1, 0.1), line: 0 }, { c: 'a', quad: q(0, 0), line: 0 },
      { c: 'b', quad: q(NaN, 1), line: 0 }, { c: 'c', quad: q(1e9, -1e9), line: 0 }, { c: ' ', quad: q(5, 5), line: 0 },
      { c: '|', quad: q(1, 2), line: 0 }, { c: '😀', quad: q(3, 3), line: 1 }, { c: 'a', quad: q(0.24, 0.26), line: 1 },
    ];
    const after: Char[] = [
      { c: 'a', quad: q(0, 0), line: 0 }, { c: 'b', quad: q(NaN, 1), line: 0 }, { c: 'c', quad: q(1e9 + 0.4, -1e9), line: 0 },
      { c: '|', quad: q(1.5, 2), line: 0 }, { c: '😀', quad: q(3.6, 3), line: 1 },
    ];
    expect(missingChars(before, after)).toEqual(oldMissingChars(before, after));
    expect(missingChars(after, before)).toEqual(oldMissingChars(after, before));
  });
});
