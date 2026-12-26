// The diagnostic log leaves the app (Save log, and on quit): no document text may reach it, and
// no line may be lost to `log_append`'s limit of 200 lines per call.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

let mod: typeof import('../../src/log');
const calls: string[][] = [];

beforeAll(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    addEventListener() {}, setTimeout, clearTimeout,
    __TAURI_INTERNALS__: { invoke: async (cmd: string, args: { lines: string[] }) => { if (cmd === 'log_append') calls.push(args.lines); return null; } },
  });
  vi.stubGlobal('document', { addEventListener() {} });
  mod = await import('../../src/log');
});
afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('scrub', () => {
  it('replaces quoted text with its length', () => {
    expect(mod.scrub('MuPDF still finds "secret" (1 found, 0 expected)')).toBe('MuPDF still finds "<6 chars>" (1 found, 0 expected)');
    expect(mod.scrub('no quotes here')).toBe('no quotes here');
  });
  it('leaves none of a document text that contains quotes itself', () => {
    for (const text of ['call "Bob" now', '5" pipe', 'O\'Brien "Bob" O\'Neil', '“Bob” said', 'two\nlines "Bob" x']) {
      const out = mod.scrub(`page 1: unmarked text was removed: "${text}"`);
      expect(out, text).toMatch(/^page 1: unmarked text was removed: "<\d+ chars>"$/);
    }
    expect(mod.scrub(`cannot read 'call "Bob" now'`)).toMatch(/^cannot read "<\d+ chars>"$/);
  });
});

it('sends more than 200 lines in several calls, in order', async () => {
  calls.length = 0;
  for (let i = 0; i < 450; i++) mod.log('n', { i });
  await vi.advanceTimersByTimeAsync(600);
  expect(calls.map((c) => c.length)).toEqual([200, 200, 50]);
  expect(calls.flat().map((l) => JSON.parse(l).i)).toEqual(Array.from({ length: 450 }, (_, i) => i));
});
