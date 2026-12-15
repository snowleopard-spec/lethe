const out = document.getElementById('out')!;
const res: Record<string, string> = {};
async function run(name: string, w: Worker, bytes: Uint8Array) {
  return new Promise<void>((ok) => {
    w.onmessage = (e) => { if (e.data === '__ready') { w.postMessage(bytes.slice()); return; } res[name] = String(e.data); ok(); };
    w.onerror = (e) => { res[name] = 'ERROR ' + e.message; ok(); };
  });
}
const bytes = new Uint8Array(await (await fetch('./sample.pdf')).arrayBuffer());
await Promise.all([
  run('mupdf', new Worker(new URL('./mupdf.worker.ts', import.meta.url), { type: 'module' }), bytes),
  run('pdfjs', new Worker(new URL('./pdfjs.worker.ts', import.meta.url), { type: 'module' }), bytes),
  run('pdfium', new Worker(new URL('./pdfium.worker.ts', import.meta.url), { type: 'module' }), bytes),
]);
out.textContent = JSON.stringify(res);
out.dataset.done = '1';
