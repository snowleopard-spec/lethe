// SPEC_B B6.3: debug-only network probe (LETHE_NETWORK_PROBE). Built only with
// `vite build --mode probe`; publish-local.sh checks the release dist/ has no trace of it.
// Every attempt must fail. The result is reported by navigating to /__probe?…, which
// the debug build's navigation handler prints before exiting.
export const MARKER = 'LETHE_NETWORK_PROBE';
const TARGET = 'https://example.com/';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function viaWorker(nested: boolean): Promise<string> {
  return new Promise((res) => {
    try {
      const w = new Worker(new URL('./probe.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (m) => res(String(m.data));
      w.onerror = (e) => res('worker-error:' + (e.message || ''));
      w.postMessage({ target: TARGET, nested });
      setTimeout(() => res('timeout'), 20_000);
    } catch (e) {
      res('worker-ctor:' + (e as Error).message);
    }
  });
}

export async function runProbe(): Promise<void> {
  const r: Record<string, string> = { marker: MARKER };
  r.fetch = await fetch(TARGET, { mode: 'no-cors', cache: 'no-store' }).then(() => 'LOADED', (e: Error) => 'blocked:' + e.message);
  r.workerFetch = await viaWorker(false);
  r.nestedWorkerFetch = await viaWorker(true);
  r.img = await new Promise<string>((res) => {
    const i = new Image();
    i.onload = () => res('LOADED');
    i.onerror = () => res('blocked');
    setTimeout(() => res('timeout'), 15_000);
    i.src = TARGET + '?' + Date.now();
  });
  r.ws = await new Promise<string>((res) => {
    try {
      const s = new WebSocket('wss://echo.websocket.org/');
      s.onopen = () => { res('OPEN'); s.close(); };
      s.onerror = () => res('blocked');
      setTimeout(() => res('timeout'), 15_000);
    } catch (e) {
      res('blocked:' + (e as Error).message);
    }
  });
  r.windowOpen = window.open(TARGET) ? 'WINDOW' : 'null';
  const a = document.createElement('a');
  a.href = TARGET;
  a.target = '_blank';
  document.body.append(a);
  a.click();
  a.remove();
  await sleep(1500);
  location.href = TARGET; // the navigation handler must refuse this
  await sleep(2500);
  r.navigation = location.origin === new URL(TARGET).origin ? 'LEFT' : 'stayed';
  location.href = '/__probe?' + new URLSearchParams(r).toString();
}
