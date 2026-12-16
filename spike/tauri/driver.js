// P0 spike driver: injected into a copy of dist/. Runs network probes, drives one
// redaction of fixture.pdf, tries blob: and data: downloads, then navigation probes,
// and reports everything by navigating to /__probe?... (printed by main.rs).
(() => {
  const R = { errors: [] };
  const MODE = new URLSearchParams(document.currentScript ? '' : '').get('x'); // unused
  window.addEventListener('error', (e) => R.errors.push(String(e.message || e)));
  window.addEventListener('unhandledrejection', (e) => R.errors.push('rej:' + String(e.reason)));
  const beacon = (m) => { const f = document.createElement('iframe'); f.style.display='none'; f.src = '/__log?' + encodeURIComponent(m); (document.body||document.documentElement).append(f); setTimeout(() => f.remove(), 500); };
  beacon('driver-loaded');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (sel, ms) => {
    const t = Date.now();
    while (Date.now() - t < ms) { const el = document.querySelector(sel); if (el) return el; await sleep(100); }
    throw new Error('timeout ' + sel);
  };
  const report = () => {
    const q = Object.entries(R).map(([k, v]) => k + '=' + encodeURIComponent(typeof v === 'string' ? v : JSON.stringify(v))).join('&');
    location.href = '/__probe?' + q;
  };
  setTimeout(() => { R.watchdog = 'fired'; report(); }, 240_000);

  // Capture the app's blob so we can retry the save as a data: URL.
  let lastBlob = null;
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { lastBlob = b; return orig(b); };

  const target = 'https://example.com/';
  async function netProbes() {
    beacon('net-start');
    R.fetch = await fetch(target, { mode: 'no-cors', cache: 'no-store' }).then(() => 'LOADED', (e) => 'blocked:' + e.message);
    R.workerFetch = await new Promise((res) => {
      try {
        const w = new Worker('/probe-worker.js');
        w.onmessage = (m) => res(m.data);
        w.onerror = (e) => res('worker-error:' + (e.message || ''));
        setTimeout(() => res('timeout'), 15000);
      } catch (e) { res('worker-ctor:' + e.message); }
    });
    R.img = await new Promise((res) => {
      const i = new Image();
      i.onload = () => res('LOADED');
      i.onerror = () => res('blocked');
      setTimeout(() => res('timeout'), 15000);
      i.src = target + 'favicon.ico?' + Date.now();
    });
    R.ws = await new Promise((res) => {
      try {
        const s = new WebSocket('wss://echo.websocket.org/');
        s.onopen = () => { res('OPEN'); s.close(); };
        s.onerror = () => res('blocked');
        setTimeout(() => res('timeout'), 15000);
      } catch (e) { res('ctor:' + e.message); }
    });
  }

  async function drive() {
    beacon('drive-start ' + JSON.stringify(R));
    const t0 = Date.now();
    const input = await waitFor('input[type=file]', 20000);
    const bytes = await (await fetch('/fixture.pdf')).arrayBuffer();
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], '01-plain.pdf', { type: 'application/pdf' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor('.page canvas.render', 60000);
    R.rendered = Date.now() - t0; beacon('rendered');
    const s = document.querySelector('input[type=search]');
    s.value = 'SECRET-7Q4X';
    s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor('.mark-row', 30000);
    [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Redact & verify')).click();
    const h = await waitFor('.panel-head h2.ok, .panel-head h2.bad', 180000);
    R.gate = h.textContent.trim(); beacon('gate ' + R.gate);
    R.gateMs = Date.now() - t0;
    if (h.classList.contains('ok')) {
      [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Download')).click();
      await sleep(4000);
      R.blobCaptured = !!lastBlob;
      if (lastBlob) {
        const url = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(lastBlob); });
        const a = document.createElement('a'); a.href = url; a.download = 'spike-data-url.pdf'; document.body.append(a); a.click(); a.remove();
        await sleep(4000);
        // Large data: URL (~40 MB payload) for the Maximum-mode size question.
        const big = new Uint8Array(40 * 1024 * 1024); for (let i = 0; i < big.length; i += 4096) big[i] = i & 255;
        const bigUrl = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(new Blob([big])); });
        const b = document.createElement('a'); b.href = bigUrl; b.download = 'spike-big-40mb.bin'; document.body.append(b); b.click(); b.remove();
        await sleep(10000);
      }
    }
  }

  async function navProbes() {
    beacon('nav-start');
    const w = window.open(target);
    R.windowOpen = w ? 'returned-window' : 'null';
    await sleep(1500);
    const a = document.createElement('a'); a.href = target; a.target = '_blank'; document.body.append(a); a.click(); a.remove();
    await sleep(1500);
    location.href = target; // must be blocked by on_navigation
    await sleep(2500);
    R.stillHere = location.pathname;
  }

  async function run() {
    R.ua = navigator.userAgent;
    R.cspMeta = !!document.querySelector('meta[http-equiv=Content-Security-Policy]');
    try { await netProbes(); } catch (e) { R.errors.push('net:' + e.message); }
    if (!location.search.includes('netonly') && !window.__SPIKE_NETONLY) {
      try { await drive(); } catch (e) { R.errors.push('drive:' + e.message); }
    }
    try { await navProbes(); } catch (e) { R.errors.push('nav:' + e.message); }
    report();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
