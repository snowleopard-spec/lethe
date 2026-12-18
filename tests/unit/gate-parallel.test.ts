// SPEC_C C7: the gate runs the three engines side by side; failures still fail closed with
// the same details as when they ran one after another.
import { describe, it, expect } from 'vitest';
import { runGate, type StepEvent } from '../../src/gate/gate';
import type { Engines } from '../../src/pipeline/engines';
import type { Mark, SearchListEntry } from '../../src/model/types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Log = string[];

/** Fake engines: every call logs its start and end; `boom` names calls that throw. */
function fakes(log: Log, boom: Set<string> = new Set()): Engines {
  const call = <T>(name: string, ms: number, value: T) => async (): Promise<T> => {
    log.push(`start ${name}`);
    await sleep(ms);
    log.push(`end ${name}`);
    if (boom.has(name)) throw new Error('boom');
    return value;
  };
  const texts = ['page one text', 'page two'];
  return {
    mupdf: {
      pageTexts: call('mupdf.text', 5, texts),
      checkB: call('mupdf.B', 20, { b1: [], b2: [], b3: [] }),
      checkC: call('mupdf.C', 20, { details: [], stats: { raw: 1 } }),
      checkE: call('mupdf.E', 20, { e1: [], e2: [], stats: { diff: 1 } }),
      checkD: call('mupdf.D', 20, []),
    },
    pdfjs: { pageTexts: call('pdfjs.text', 30, texts) },
    pdfium: { pageTexts: call('pdfium.text', 10, texts), checkB1: call('pdfium.B1', 10, []) },
  } as unknown as Engines;
}

const marks: Mark[] = [{ id: 'm1', kind: 'text', page: 0, quads: [[0, 0, 1, 0, 0, 1, 1, 1]], text: 'one' }];
const list: SearchListEntry[] = [{ markId: 'm1', needle: 'one', source: 'marked-text', markedCount: 1, before: { mupdf: 1, pdfjs: 1, pdfium: 1 } }];
const input = (mode: 'normal' | 'maximum') => ({ marks, searchList: mode === 'normal' ? list : [], regions: [], mode, dpi: 200 });

describe('runGate side by side (SPEC_C C7)', () => {
  it('starts the pdf.js and PDFium calls before the MuPDF chain ends', async () => {
    const log: Log = [];
    const steps: StepEvent[] = [];
    const g = await runGate(fakes(log), input('maximum'), (e) => steps.push(e));
    const at = (s: string) => log.indexOf(s);
    expect(at('start pdfjs.text')).toBeLessThan(at('end mupdf.text'));
    expect(at('start pdfium.text')).toBeLessThan(at('end mupdf.text'));
    expect(at('start pdfium.B1')).toBeLessThan(at('end mupdf.B'));
    expect(at('end pdfjs.text')).toBeLessThan(at('end mupdf.D'));
    // Each engine's own calls stay in order.
    expect(log.filter((l) => l.includes('mupdf.')).filter((l) => l.startsWith('start'))).toEqual(['start mupdf.text', 'start mupdf.B', 'start mupdf.C', 'start mupdf.E', 'start mupdf.D']);
    expect(g.checks.map((c) => c.id)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(g.passed).toBe(false); // the fake text is not empty: Maximum mode's check A fails
    // "pixels" is reported once active and once ended, covering both parts.
    expect(steps.filter((s) => s.step === 'pixels').map((s) => s.state)).toEqual(['active', 'done']);
  });

  it('passes in normal mode with nothing found', async () => {
    const g = await runGate(fakes([]), { ...input('normal'), searchList: [{ ...list[0], needle: 'absent', markedCount: 0, before: { mupdf: 0, pdfjs: 0, pdfium: 0 } }] });
    expect(g.checks.map((c) => [c.id, c.passed])).toEqual([['A', false], ['B', true], ['C', true], ['E', true]]);
  });

  it('a throwing engine fails closed with the same details as before', async () => {
    const boom = new Set(['pdfium.text', 'pdfium.B1', 'mupdf.C', 'mupdf.E']);
    const g = await runGate(fakes([], boom), input('normal'));
    const msgs = Object.fromEntries(g.checks.map((c) => [c.id, c.details.map((d) => d.message)]));
    expect(msgs.A).toContain('PDFium could not read the redacted file: boom');
    expect(msgs.B).toEqual(['PDFium could not render the file: boom']);
    expect(msgs.C).toEqual(['The file structure could not be read: boom']);
    expect(msgs.E).toEqual(['Comparison failed: boom']);
    expect(g.passed).toBe(false);
    expect(g.overridable).toBe(false);

    const g2 = await runGate(fakes([], new Set(['mupdf.B', 'mupdf.text'])), input('normal'));
    const m2 = Object.fromEntries(g2.checks.map((c) => [c.id, c.details.map((d) => d.message)]));
    expect(m2.A).toContain('MuPDF could not read the redacted file: boom');
    expect(m2.B).toEqual(['MuPDF could not render the file: boom']);
  });
});
