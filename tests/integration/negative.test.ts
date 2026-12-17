// §10.2: simulated failures. The gate MUST fail, on the named check.
import { describe, it, expect } from 'vitest';
import * as mupdf from 'mupdf';
import { openSession, marksFrom, run, fixture } from './harness';
import { runGate } from '../../src/gate/gate';
import { buildSearchList } from '../../src/pipeline/run';
import type { CheckId, GateResult, Mark } from '../../src/model/types';
import { SECRET, IMG_SECRET_RECT, SIG } from '../fixtures-src/constants.mjs';

const check = (g: GateResult, id: CheckId) => g.checks.find((c) => c.id === id)!;
const failedIds = (g: GateResult) => g.checks.filter((c) => !c.passed).map((c) => c.id);

/** Run the gate on an output produced some other way (tampered or simulated). */
async function regate(s: Awaited<ReturnType<typeof openSession>>, marks: Mark[], output: Uint8Array, mode: 'normal' | 'maximum' = 'normal', intermediate?: Uint8Array) {
  const searchList = await buildSearchList(s.engines, marks);
  const regions = await s.engines.mupdf.regions(marks);
  for (const e of ['mupdf', 'pdfjs', 'pdfium'] as const) await s.engines[e].load('output', output.slice());
  if (intermediate) await s.engines.mupdf.load('intermediate', intermediate);
  return runGate(s.engines, { marks, searchList, regions, mode, dpi: 200 });
}

describe('negative tests: the gate must fail', () => {
  it('incremental save → C', async () => {
    const s = await openSession('01-plain.pdf');
    const marks = await marksFrom(s, [{ find: SECRET }]);
    const good = await run(s, marks);
    expect(good.gate.passed).toBe(true);
    const d = new mupdf.PDFDocument(good.output.slice());
    d.loadPage(0).getObject().put('Rotate', 0);
    const tampered = d.saveToBuffer('incremental').asUint8Array().slice();
    const g = await regate(s, marks, tampered);
    expect(check(g, 'C').passed).toBe(false);
    expect(check(g, 'C').details.some((x) => x.message.startsWith('Saved incrementally'))).toBe(true);
  });

  it('black box over text, no real redaction → A', async () => {
    const s = await openSession('01-plain.pdf');
    const r = await run(s, await marksFrom(s, [{ find: SECRET }]), { faults: { skipTextRemoval: true } });
    expect(r.gate.passed).toBe(false);
    expect(check(r.gate, 'A').passed).toBe(false);
  });

  // Proves the TJ workaround is what makes 31/32 pass: without it MuPDF moves the rest of
  // the line, and check E catches it (as in the owner's first feedback, 2026-12-17).
  for (const file of ['31-tj-kerning.pdf', '32-tj-scaled.pdf']) {
    it(`${file} without the TJ workaround → E (text after the mark moved)`, async () => {
      const s = await openSession(file);
      const r = await run(s, await marksFrom(s, [{ find: SECRET }]), { faults: { skipTjSplit: true } });
      expect(r.gate.passed).toBe(false);
      expect(check(r.gate, 'E').passed).toBe(false);
      expect(check(r.gate, 'E').details.some((x) => x.message.includes('unmarked text was removed'))).toBe(true);
    });
  }

  it('metadata left in place → C', async () => {
    const s = await openSession('14-metadata.pdf');
    const r = await run(s, await marksFrom(s, [{ find: SECRET }]), { faults: { skipStrip: true } });
    expect(check(r.gate, 'C').passed).toBe(false);
  });

  it('image pixels not blanked under a black box → B2 (B1 alone passes)', async () => {
    const s = await openSession('11-secret-in-image.pdf');
    const i = IMG_SECRET_RECT;
    const marks = await marksFrom(s, [{ area: { x0: i.x - 2, y0: i.y - 2, x1: i.x + i.w + 2, y1: i.y + i.h + 2 }, space: 'user' }]);
    const r = await run(s, marks, { faults: { skipImageBlanking: true } });
    const b = check(r.gate, 'B');
    expect(b.passed).toBe(false);
    expect(b.details.every((x) => x.message.includes('image pixels'))).toBe(true);
    expect(b.details.some((x) => x.message.includes('not black'))).toBe(false); // B1 passed
  });

  it('complex path partly under a mark → B3', async () => {
    const s = await openSession('24-vector-signature.pdf');
    const r = await run(s, await marksFrom(s, [{ area: { x0: SIG.x, y0: SIG.y - 5, x1: SIG.x + 60, y1: SIG.y + 25 }, space: 'user' }]));
    expect(failedIds(r.gate)).toEqual(['B']);
    expect(r.gate.overridable).toBe(false); // never "Save anyway" when a mark may leak
  });

  it('unmarked text removed → E', async () => {
    const s = await openSession('01-plain.pdf');
    const marks = await marksFrom(s, [{ find: SECRET }]);
    const extra = await marksFrom(s, [{ find: 'ordinary and must survive' }]);
    await s.engines.mupdf.applyMarks([...marks, ...extra]);
    const { output } = await s.engines.mupdf.clean({ maximum: false, dpi: 200 });
    const g = await regate(s, marks, output);
    expect(check(g, 'E').passed).toBe(false);
    expect(check(g, 'E').details.some((x) => x.message.includes('unmarked text was removed'))).toBe(true);
    expect(g.overridable).toBe(false); // lost text (E1) blocks
  });

  it('unmarked graphic removed → E', async () => {
    const s = await openSession('25-background-rules.pdf');
    const marks = await marksFrom(s, [{ find: SECRET }]);
    // A box over the right-hand table border only (no text there).
    const extra = await marksFrom(s, [{ area: { x0: 545, y0: 636, x1: 560, y1: 684 }, space: 'user' }]);
    await s.engines.mupdf.applyMarks([...marks, ...extra]);
    const { output } = await s.engines.mupdf.clean({ maximum: false, dpi: 200 });
    const g = await regate(s, marks, output);
    expect(check(g, 'E').passed).toBe(false);
    expect(check(g, 'E').details.some((x) => x.message.includes('outside the marks changed'))).toBe(true);
    // A removed hairline still fails with E2's shift tolerance; only E2 failed, so the
    // user may look at it and save anyway.
    expect(g.overridable).toBe(true);
  });

  it('"before" counts from the original instead of the working copy (fixture 12) → coverage rule', async () => {
    const s = await openSession('12-form-field.pdf');
    const marks = await marksFrom(s, [{ find: SECRET }]);
    for (const e of ['mupdf', 'pdfjs', 'pdfium'] as const) await s.engines[e].load('original', fixture('12-form-field.pdf'));
    const r = await run(s, marks, { beforeKey: 'original' });
    const a = check(r.gate, 'A');
    expect(a.passed).toBe(false);
    expect(a.details.some((x) => x.message.startsWith('could not independently verify'))).toBe(true);
  });

  it('Maximum mode: a text layer and a font remain → A and C', async () => {
    const s = await openSession('01-plain.pdf');
    const r = await run(s, await marksFrom(s, [{ find: SECRET }]), { mode: 'maximum', rasterFaults: { keepText: true } });
    expect(check(r.gate, 'A').passed).toBe(false);
    expect(check(r.gate, 'C').passed).toBe(false);
  });

  it('Maximum mode: a page rasterised blank → D', async () => {
    const s = await openSession('06-rotated.pdf');
    const r = await run(s, await marksFrom(s, [{ find: SECRET }]), { mode: 'maximum', rasterFaults: { blankPage: 1 } });
    expect(check(r.gate, 'D').passed).toBe(false);
  });

  it('Maximum mode: a page with the wrong rotation → D', async () => {
    const s = await openSession('06-rotated.pdf');
    const r = await run(s, await marksFrom(s, [{ find: SECRET }]), { mode: 'maximum', rasterFaults: { rotatePage: 0 } });
    expect(check(r.gate, 'D').passed).toBe(false);
  });
});
