// Diagnostic log (no document content). In the Mac app, lines are sent in batches to
// one Rust command, `log_append`, which appends them to the app's own log file
// (~/Library/Containers/com.lethe.app/Data/Library/Logs/Lethe/lethe.log). In a browser
// there is no such command and the log is a no-op.
//
// Rules: log timings, counts, sizes, page numbers, check ids and outcomes. Never
// document text, file names, search terms or pixels. Free text (error and gate
// messages) goes through `scrub`, which replaces anything in quotes with its length.

type Fields = Record<string, string | number | boolean | null | undefined | number[]>;
type Invoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

const session = Math.random().toString(36).slice(2, 8);
const queue: string[] = [];
let timer: number | undefined;

function invoker(): Invoke | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } };
  return w.__TAURI_INTERNALS__?.invoke ?? null;
}

/** Replace quoted text (where gate and error messages put document text) with its length. */
export function scrub(s: string): string {
  return s.replace(/"[^"]*"|“[^”]*”|'[^']*'/g, (m) => `"<${[...m].length - 2} chars>"`).slice(0, 300);
}

export function log(event: string, fields: Fields = {}): void {
  const line: Fields = { t: new Date().toISOString(), s: session, ev: event };
  for (const [k, v] of Object.entries(fields)) line[k] = typeof v === 'string' ? scrub(v) : v;
  queue.push(JSON.stringify(line));
  if (timer === undefined) timer = window.setTimeout(flush, 500);
}

/** Time an async step: logs `<event>` with `ms`, and `ok: false` plus a scrubbed error if it throws. */
export async function timed<T>(event: string, fields: Fields, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    const r = await fn();
    log(event, { ...fields, ms: Math.round(performance.now() - t0) });
    return r;
  } catch (e) {
    log(event, { ...fields, ms: Math.round(performance.now() - t0), ok: false, error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

function flush(): void {
  timer = undefined;
  const inv = invoker();
  const lines = queue.splice(0, queue.length);
  if (!inv || !lines.length) return;
  inv('log_append', { lines }).catch(() => { /* logging must never break the app */ });
}

window.addEventListener('error', (e) => log('error', { message: e.message, where: `${String(e.filename).split('/').pop()}:${e.lineno}` }));
window.addEventListener('unhandledrejection', (e) => log('error', { message: e.reason instanceof Error ? e.reason.message : String(e.reason) }));
