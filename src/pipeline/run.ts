// §6 orchestration: open → working copy; marks → search list → redact → clean → gate.

import type { GateResult, Mark, Mode, SearchListEntry } from '../model/types';
import { countPrepared, prepareTexts, type PreparedPage } from '../model/normalise';
import { runGate, type OnStep, type OnTiming } from '../gate/gate';
import type { Engines } from './engines';
import type { OpenInfo } from '../engines/mupdf/flatten';
import type { RedactFaults, RasterFaults } from '../engines/mupdf/redact';

export type OpenResult = { ok: true; working: Uint8Array; info: OpenInfo } | { ok: false; reason: 'needs-password' };

/** §6.1: build the working copy and give each engine its own copy of it. */
export async function openDocument(engines: Engines, original: Uint8Array, password?: string): Promise<OpenResult> {
  // No .slice() here: a worker call copies its arguments (structured clone), and the Node
  // wrapper `local()` copies byte arrays, so each engine still gets its own copy (§7.1).
  const r = await engines.mupdf.flatten(original, password);
  if ('error' in r) return { ok: false, reason: 'needs-password' };
  await engines.pdfjs.load('working', r.working);
  await engines.pdfium.load('working', r.working);
  return { ok: true, working: r.working, info: r.info };
}

/** §6.2 + §7.1 "before": search list with every engine's count on the working copy. */
export async function buildSearchList(engines: Engines, marks: Mark[], key = 'working'): Promise<SearchListEntry[]> {
  // The three engines run in their own workers: ask them in parallel.
  const [list, pj, pf] = await Promise.all([
    engines.mupdf.searchList(key, marks),
    engines.pdfjs.pageTexts(key).catch(() => null),
    engines.pdfium.pageTexts(key).catch(() => null),
  ]);
  if (!list.length) return list;
  // Normalise each engine's pages once, and count each distinct needle once (SPEC_C C2).
  const counter = (texts: string[] | null) => {
    if (!texts) return () => 0;
    const pages: PreparedPage[] = prepareTexts(texts);
    const memo = new Map<string, number>();
    return (needle: string) => {
      let n = memo.get(needle);
      if (n === undefined) { n = countPrepared(pages, needle).count; memo.set(needle, n); }
      return n;
    };
  };
  const countPj = counter(pj), countPf = counter(pf);
  for (const e of list) {
    e.before.pdfjs = countPj(e.needle);
    e.before.pdfium = countPf(e.needle);
  }
  return list;
}

export type RunOptions = {
  mode: Mode;
  dpi: 200 | 300;
  /** Negative-test hooks only. */
  faults?: RedactFaults;
  rasterFaults?: RasterFaults;
  /** Negative-test hook: compute "before" counts from this key instead of 'working'. */
  beforeKey?: string;
  /** Tests only: keep the engines' copies of the output after the run. */
  keepOutput?: boolean;
};

export type RunResult = { output: Uint8Array; gate: GateResult; searchList: SearchListEntry[] };

/** Time one awaited step for the log. */
async function timedStep<T>(onTiming: OnTiming, what: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  const r = await fn();
  onTiming(what, Math.round(performance.now() - t0));
  return r;
}

export async function redactAndVerify(engines: Engines, marks: Mark[], opts: RunOptions, onStep: OnStep = () => {}, onTiming: OnTiming = () => {}): Promise<RunResult> {
  const maximum = opts.mode === 'maximum';
  const searchList = await timedStep(onTiming, 'search-list', () => buildSearchList(engines, marks, opts.beforeKey ?? 'working'));
  const regions = await timedStep(onTiming, 'regions', () => engines.mupdf.regions(marks));

  onStep({ step: 'redact', state: 'active' });
  await engines.mupdf.applyMarks(marks, opts.faults);
  onStep({ step: 'redact', state: 'done' });
  onStep({ step: 'clean', state: 'active' });
  const red = await engines.mupdf.clean({ maximum, dpi: opts.dpi, faults: opts.faults, rasterFaults: opts.rasterFaults });
  onStep({ step: 'clean', state: 'done' });
  let output = red.output;
  if (maximum) {
    onStep({ step: 'rasterise', state: 'active' });
    output = await engines.mupdf.rasterise({ maximum, dpi: opts.dpi, rasterFaults: opts.rasterFaults });
    onStep({ step: 'rasterise', state: 'done' });
  }
  // Each engine gets its own copy of the output bytes (§7.1): the call copies them.
  await timedStep(onTiming, 'load-output', () => Promise.all([engines.pdfjs.load('output', output), engines.pdfium.load('output', output)]));

  const gate = await runGate(engines, { marks, searchList, regions, mode: opts.mode, dpi: opts.dpi }, onStep, onTiming);
  // Free each engine's copy of the output: only the caller's copy is needed from here on.
  if (!opts.keepOutput) await Promise.all([engines.mupdf.release(), engines.pdfjs.unload('output'), engines.pdfium.unload('output')]);
  return { output, gate, searchList };
}
