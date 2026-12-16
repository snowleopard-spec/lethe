// SPEC_B B6.3 probe worker: fetches the target itself, or starts a nested worker that
// does (as pdf.js starts a worker inside ours).
self.onmessage = (e: MessageEvent<{ target: string; nested: boolean }>) => {
  const { target, nested } = e.data;
  if (!nested) {
    fetch(target, { mode: 'no-cors', cache: 'no-store' }).then(() => postMessage('LOADED'), (err: Error) => postMessage('blocked:' + err.message));
    return;
  }
  try {
    const inner = new Worker(new URL('./probe.worker.ts', import.meta.url), { type: 'module' });
    inner.onmessage = (m) => postMessage(m.data);
    inner.onerror = (err) => postMessage('inner-error:' + (err.message || ''));
    inner.postMessage({ target, nested: false });
  } catch (err) {
    postMessage('inner-ctor:' + (err as Error).message);
  }
};
