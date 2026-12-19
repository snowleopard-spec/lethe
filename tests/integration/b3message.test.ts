// Check B3's message names what the user drew (owner's log 2026-12-19: two text marks failed
// B3 with "extends beyond your box", though no box was drawn).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { FIXTURES } from './harness';
import { checkB3, B3_MESSAGE, B3_TEXT_MESSAGE } from '../../src/engines/mupdf/checks';
import type { MarkRegion } from '../../src/model/regions';
import { SIG } from '../fixtures-src/constants.mjs';

const H = 792;
// Part of the curved signature, in MuPDF page space (y down).
const box = { x0: SIG.x, y0: H - (SIG.y + 25), x1: SIG.x + 60, y1: H - (SIG.y - 5) };
const quad = [box.x0, box.y0, box.x1, box.y0, box.x0, box.y1, box.x1, box.y1] as MarkRegion['box'][number];

describe('Check B3 message', () => {
  const doc = new mupdf.PDFDocument(fs.readFileSync(path.join(FIXTURES, '24-vector-signature.pdf')));
  it('a box mark: enlarge the box', () => {
    const d = checkB3(doc, [{ markId: 'a', page: 0, kind: 'area', box: [quad], removal: [quad] }]);
    expect(d).toHaveLength(1);
    expect(d[0].message).toBe(B3_MESSAGE(0));
  });
  it('a text mark: no box to enlarge', () => {
    const d = checkB3(doc, [{ markId: 't', page: 0, kind: 'text', box: [quad], removal: [quad] }]);
    expect(d).toHaveLength(1);
    expect(d[0].markId).toBe('t');
    expect(d[0].message).toBe(B3_TEXT_MESSAGE(0));
    expect(d[0].message).not.toContain('your box');
  });
});
