// Minimal typed RPC between the UI thread and an engine worker.
//
// A module worker with top-level await (MuPDF loads its wasm that way) drops messages that
// arrive before its handler is installed, so the worker posts READY first and the client
// waits for it (NOTES.md, Phase 0).

import type { Remote } from './remote';

const READY = '__lethe_ready__';

type Call = { id: number; method: string; args: unknown[] };
type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

function transferables(v: unknown, out: Transferable[] = [], depth = 0): Transferable[] {
  if (depth > 4 || v === null || typeof v !== 'object') return out;
  if (ArrayBuffer.isView(v)) {
    if (v.buffer instanceof ArrayBuffer && v.byteOffset === 0 && v.byteLength === v.buffer.byteLength && !out.includes(v.buffer)) out.push(v.buffer);
    return out;
  }
  for (const x of Array.isArray(v) ? v : Object.values(v)) transferables(x, out, depth + 1);
  return out;
}

/** Worker side: serve every method of the object made by `factory`. */
export function expose(factory: () => object | Promise<object>): void {
  const scope = self as unknown as DedicatedWorkerGlobalScope;
  let target: Record<string, unknown> | null = null;
  const queue: Call[] = [];
  const handle = async (c: Call) => {
    let reply: Reply;
    try {
      const fn = target![c.method];
      if (typeof fn !== 'function') throw new Error(`no method ${c.method}`);
      const value = await (fn as (...a: unknown[]) => unknown).apply(target, c.args);
      reply = { id: c.id, ok: true, value };
    } catch (e) {
      reply = { id: c.id, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    scope.postMessage(reply, reply.ok ? transferables(reply.value) : []);
  };
  scope.onmessage = (e: MessageEvent<Call>) => {
    if (target) void handle(e.data);
    else queue.push(e.data);
  };
  void Promise.resolve(factory()).then((t) => {
    target = t as Record<string, unknown>;
    scope.postMessage(READY);
    for (const c of queue.splice(0)) void handle(c);
  });
}

/** Each connected worker's pending calls, so `stop` can settle them. */
const pendingOf = new WeakMap<Worker, Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>>();

/**
 * Stop a worker for good. Calls still waiting on it fail at once ("engine restarted") instead of
 * waiting forever: a never-settled call keeps the worker referenced, and WebKit then does not
 * release a stopped worker's memory (measured 2026-12-19: +200–330 MB kept per stopped MuPDF
 * worker that was still referenced, none once dropped).
 */
export function stop(worker: Worker): void {
  worker.terminate();
  worker.onmessage = null;
  worker.onerror = null;
  const pending = pendingOf.get(worker);
  if (pending) {
    const err = new Error('engine restarted');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  }
  pendingOf.delete(worker);
}

/** UI side: a typed proxy for the worker's object. Resolves once the worker is ready. */
export function connect<T>(worker: Worker): Promise<Remote<T>> {
  let next = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  pendingOf.set(worker, pending);
  return new Promise((resolveReady, rejectReady) => {
    worker.onerror = (e) => {
      const err = new Error(e.message || 'worker failed to start');
      rejectReady(err);
      for (const p of pending.values()) p.reject(err);
      pending.clear();
    };
    worker.onmessage = (e: MessageEvent<Reply | string>) => {
      if (e.data === READY) {
        const proxy = new Proxy({}, {
          get(_t, method) {
            if (method === 'then') return undefined; // not a thenable
            return (...args: unknown[]) => new Promise((resolve, reject) => {
              if (!pendingOf.has(worker)) return reject(new Error('engine restarted'));
              const id = next++;
              pending.set(id, { resolve, reject });
              // Copies, never transfers, of arguments: the caller keeps its buffers.
              worker.postMessage({ id, method: String(method), args } satisfies Call);
            });
          },
        });
        resolveReady(proxy as Remote<T>);
        return;
      }
      const r = e.data as Reply;
      const p = pending.get(r.id);
      if (!p) return;
      pending.delete(r.id);
      if (r.ok) p.resolve(r.value);
      else p.reject(new Error(r.error));
    };
  });
}
