// §7: the verification gate. Orchestrates checks across the three engines and produces a
// GateResult. Download is allowed only if `passed` is true.

import type { CheckResult, EngineId, GateDetail, GateResult, Mark, Mode, SearchListEntry } from '../model/types';
import { ENGINES } from '../model/types';
import { countPrepared, prepareTexts } from '../model/normalise';
import type { MarkRegion } from '../model/regions';
import type { Engines } from '../pipeline/engines';

export type StepId =
  | 'redact' | 'clean' | 'rasterise'
  | 'text-mupdf' | 'text-pdfjs' | 'text-pdfium'
  | 'pixels' | 'structure' | 'unchanged' | 'visual';

export type StepEvent = { step: StepId; state: 'active' | 'done' | 'failed' };
export type OnStep = (e: StepEvent) => void;
/** Timings for the diagnostic log: what, milliseconds. Numbers only. */
export type OnTiming = (what: string, ms: number) => void;

export const ENGINE_NAMES: Record<EngineId, string> = { mupdf: 'MuPDF', pdfjs: 'pdf.js', pdfium: 'PDFium' };

async function guarded<T>(fn: () => Promise<T>, onError: (msg: string) => T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    return onError(e instanceof Error ? e.message : String(e));
  }
}

export function checkA(
  list: SearchListEntry[],
  marks: Mark[],
  after: Record<EngineId, string[] | { error: string }>,
): { check: CheckResult; coverage: Record<string, EngineId[]> } {
  const details: GateDetail[] = [];
  for (const e of ENGINES) {
    const a = after[e];
    if ('error' in a) details.push({ engine: e, message: `${ENGINE_NAMES[e]} could not read the redacted file: ${a.error}` });
  }
  // Each engine's output pages normalised once; each distinct needle counted once (SPEC_C C2).
  const counters = {} as Record<EngineId, (needle: string) => number>;
  for (const e of ENGINES) {
    const a = after[e];
    if ('error' in a) continue;
    const pages = prepareTexts(a);
    const memo = new Map<string, number>();
    counters[e] = (needle) => {
      let n = memo.get(needle);
      if (n === undefined) { n = countPrepared(pages, needle).count; memo.set(needle, n); }
      return n;
    };
  }
  const coverage: Record<string, EngineId[]> = {};
  const pageOf = new Map(marks.map((m) => [m.id, m.page]));
  let minVerified = 3;
  for (const entry of list) {
    const page = pageOf.get(entry.markId) ?? 0;
    const verifying = ENGINES.filter((e) => entry.before[e] > 0 && entry.before[e] === entry.before.mupdf);
    const expectedAfter = entry.before.mupdf - entry.markedCount;
    for (const e of ENGINES) {
      if ('error' in after[e]) continue;
      const n = counters[e](entry.needle);
      if (verifying.includes(e) && n > expectedAfter) {
        details.push({ page, markId: entry.markId, engine: e, message: `${ENGINE_NAMES[e]} still finds "${entry.needle}" (${n} found, ${expectedAfter} expected)` });
      } else if (expectedAfter === 0 && n > 0) {
        details.push({ page, markId: entry.markId, engine: e, message: `${ENGINE_NAMES[e]} still finds "${entry.needle}" (${n} found, none expected)` });
      }
    }
    const enough = verifying.length >= 2 || (entry.source === 'text-under-area' && verifying.length === 0);
    if (!enough) {
      details.push({ page, markId: entry.markId, message: `could not independently verify: page ${page + 1} ("${entry.needle}" is read differently by the engines; use a box mark there instead)` });
    }
    if (entry.source === 'marked-text') minVerified = Math.min(minVerified, verifying.length);
    const prev = coverage[entry.markId];
    coverage[entry.markId] = prev ? prev.filter((e) => verifying.includes(e)) : verifying;
  }
  for (const m of marks) coverage[m.id] ??= [];
  const hasText = list.some((e) => e.source === 'marked-text');
  return {
    coverage,
    check: {
      id: 'A',
      name: 'Text',
      passed: details.length === 0,
      summary: details.length ? `${details.length} problem${details.length > 1 ? 's' : ''}` : hasText ? `Text gone · ${minVerified}/3 engines` : 'Text gone · 3 engines checked',
      details,
    },
  };
}

function checkAMaximum(after: Record<EngineId, string[] | { error: string }>): CheckResult {
  const details: GateDetail[] = [];
  for (const e of ENGINES) {
    const a = after[e];
    if ('error' in a) { details.push({ engine: e, message: `${ENGINE_NAMES[e]} could not read the file: ${a.error}` }); continue; }
    a.forEach((t, page) => {
      const n = t.replace(/\s/g, '').length;
      if (n > 0) details.push({ page, engine: e, message: `${ENGINE_NAMES[e]} extracts ${n} characters of text from page ${page + 1}` });
    });
  }
  return { id: 'A', name: 'Text', passed: !details.length, summary: details.length ? 'Text found' : 'No text · 3/3 engines', details };
}

function result(id: CheckResult['id'], name: string, details: GateDetail[], okSummary: string): CheckResult {
  return { id, name, passed: details.length === 0, summary: details.length ? `${details.length} problem${details.length > 1 ? 's' : ''}` : okSummary, details };
}

export type GateInput = {
  marks: Mark[];
  searchList: SearchListEntry[];
  regions: MarkRegion[];
  mode: Mode;
  dpi: number;
};

/**
 * Runs the checks. The three engines live in their own workers, so they work side by side
 * (SPEC_C C7): MuPDF text → B → C → E (→ D); pdf.js text; PDFium text → B1. Check A runs once
 * all three texts are in. Each call keeps its own `guarded`, so an engine that fails still
 * fails closed, and the result is assembled exactly as before.
 */
export async function runGate(engines: Engines, input: GateInput, onStep: OnStep = () => {}, onTiming: OnTiming = () => {}): Promise<GateResult> {
  const { marks, searchList, regions, mode } = input;
  const fail = (msg: string) => [{ message: msg }];
  type Texts = string[] | { error: string };

  /** Output text from one engine; an engine that cannot read the file fails closed. */
  const textOf = async (e: EngineId): Promise<Texts> => {
    onStep({ step: `text-${e}`, state: 'active' });
    const t = await guarded<Texts>(() => engines[e].pageTexts('output'), (error) => ({ error }));
    onStep({ step: `text-${e}`, state: 'error' in t ? 'failed' : 'done' });
    return t;
  };

  // B has two parts in two workers: "pixels" is active from the first start to the last end.
  type BMupdf = { b1: GateDetail[]; b2: GateDetail[]; b3: GateDetail[] };
  let bMupdf: BMupdf | null = null, bPdfium: GateDetail[] | null = null, pixelsStarted = false;
  const pixelsStart = () => { if (!pixelsStarted) { pixelsStarted = true; onStep({ step: 'pixels', state: 'active' }); } };
  const bDetailsOf = (b: BMupdf, b1p: GateDetail[]) => [...b.b1, ...b1p, ...b.b2, ...b.b3];
  const pixelsEnd = () => {
    if (bMupdf && bPdfium) onStep({ step: 'pixels', state: bDetailsOf(bMupdf, bPdfium).length ? 'failed' : 'done' });
  };

  const tMupdf = textOf('mupdf'), tPdfjs = textOf('pdfjs'), tPdfium = textOf('pdfium');

  // A: text, as soon as every engine has read the output.
  const checkAP = Promise.all([tMupdf, tPdfjs, tPdfium]).then(([m, j, f]) => {
    const after: Record<EngineId, Texts> = { mupdf: m, pdfjs: j, pdfium: f };
    if (mode === 'normal') return checkA(searchList, marks, after);
    const coverage: Record<string, EngineId[]> = {};
    for (const mk of marks) coverage[mk.id] = [...ENGINES];
    return { check: checkAMaximum(after), coverage };
  });

  // MuPDF: B (render, images, drawings), C, E, and D in Maximum mode.
  const mupdfP = tMupdf.then(async () => {
    pixelsStart();
    bMupdf = await guarded(() => engines.mupdf.checkB('output', regions, { b2: mode === 'normal', b3: mode === 'normal' }), (e) => ({ b1: fail(`MuPDF could not render the file: ${e}`), b2: [], b3: [] }));
    pixelsEnd();

    onStep({ step: 'structure', state: 'active' });
    const needles = [...new Set(searchList.map((x) => x.needle))];
    const cr = await guarded(() => engines.mupdf.checkC('output', needles, mode === 'maximum'), (e) => ({ details: fail(`The file structure could not be read: ${e}`), stats: {} as Record<string, number> }));
    for (const [k, ms] of Object.entries(cr.stats)) onTiming(`C.${k}`, Math.round(ms));
    onStep({ step: 'structure', state: cr.details.length ? 'failed' : 'done' });

    // E: nothing else changed (on the normal-mode redacted file in both modes)
    onStep({ step: 'unchanged', state: 'active' });
    const eKey = mode === 'normal' ? 'output' : 'intermediate';
    const e = await guarded(() => engines.mupdf.checkE('working', eKey, regions), (err) => ({ e1: fail(`Comparison failed: ${err}`), e2: [] as GateDetail[], stats: {} as Record<string, number> }));
    for (const [k, ms] of Object.entries(e.stats)) onTiming(`E.${k}`, Math.round(ms));
    const eDetails = [...e.e1, ...e.e2];
    onStep({ step: 'unchanged', state: eDetails.length ? 'failed' : 'done' });

    let d: GateDetail[] | null = null;
    if (mode === 'maximum') {
      onStep({ step: 'visual', state: 'active' });
      d = await guarded(() => engines.mupdf.checkD('intermediate', 'output', input.dpi), (err) => fail(`Comparison failed: ${err}`));
      onStep({ step: 'visual', state: d.length ? 'failed' : 'done' });
    }
    return { c: cr.details, eDetails, d };
  });

  // PDFium: B1 with its own renderer.
  const pdfiumP = tPdfium.then(async () => {
    pixelsStart();
    bPdfium = await guarded(() => engines.pdfium.checkB1('output', regions), (e) => fail(`PDFium could not render the file: ${e}`));
    pixelsEnd();
  });

  const [a, m] = await Promise.all([checkAP, mupdfP, pdfiumP]);
  const checks: CheckResult[] = [a.check];
  checks.push(result('B', 'Pixels', bDetailsOf(bMupdf!, bPdfium!), mode === 'normal' ? 'Pixels blacked out · rendered, images, drawings' : 'Pixels blacked out · 2 renderers'));
  checks.push(result('C', 'File structure', m.c, 'Clean file · no metadata, no hidden parts'));
  checks.push(result('E', 'Nothing else changed', m.eDetails, 'Nothing else changed · text and pixels'));
  if (m.d) checks.push(result('D', 'Page images', m.d, 'Page images match the pages'));

  checks.sort((x, y) => x.id.localeCompare(y.id));
  const passed = checks.every((c2) => c2.passed);
  const failed = checks.filter((c2) => !c2.passed);
  const overridable = !passed && failed.every((c2) => c2.id === 'E' && c2.details.length > 0 && c2.details.every((d) => d.part === 'E2'));
  return { passed, checks, perMarkCoverage: a.coverage, mode, overridable };
}
