// Check E fast path, differential: skipping pages proven unchanged must give exactly the same
// Check E result as rendering every page, on every fixture and on the negative-test faults.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import * as mupdf from 'mupdf';
import { FIXTURES, openSession, marksFrom, run } from './harness';
import { checkE } from '../../src/engines/mupdf/checks';
import type { RedactFaults } from '../../src/engines/mupdf/redact';
import { SECRET } from '../fixtures-src/constants.mjs';

const files = fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.pdf') && f !== '26-encrypted.pdf').sort();
const variants: [string, RedactFaults][] = [['normal', {}], ['skipTextRemoval', { skipTextRemoval: true }], ['skipImageBlanking', { skipImageBlanking: true }], ['skipTjSplit', { skipTjSplit: true }]];

describe('Check E: skipping unchanged pages changes no result', () => {
  for (const file of files) {
    it(file, async () => {
      const s = await openSession(file);
      const hits = await s.engines.mupdf.findAll('working', SECRET);
      if (!hits.length) return; // nothing to redact by text in this fixture
      const marks = await marksFrom(s, [{ find: SECRET }]);
      const regions = await s.engines.mupdf.regions(marks);
      for (const [name, faults] of variants) {
        const r = await run(s, marks, { faults, keepOutput: true });
        const a = new mupdf.PDFDocument(s.working.slice()), b = new mupdf.PDFDocument(r.output.slice());
        const fast = checkE(a, b, regions, 2, undefined, undefined, undefined, true);
        const full = checkE(a, b, regions, 2, undefined, undefined, undefined, false);
        expect(fast, `${file} ${name}`).toEqual(full);
      }
    }, 120_000);
  }
});
