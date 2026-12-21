// pygolab: summarise Lethe diagnostic logs sent from the main account
// (/Users/Shared/Lethe-logs: Lethe.app's Save log button and quit, or scripts/send-logs.sh).
//
//   npm run logs                 the newest log file
//   npm run logs -- <file>       a given file
//   npm run logs -- --raw        print the newest file's lines as they are
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.LETHE_LOGS ?? '/Users/Shared/Lethe-logs';
const args = process.argv.slice(2);
const raw = args.includes('--raw');
let file = args.find((a) => !a.startsWith('--'));
if (!file) {
  // Newest by time: script copies are named in local time, Lethe.app's saves in UTC (…Z-lethe.log).
  const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith('.log'))
    .sort((a, b) => fs.statSync(path.join(DIR, a)).mtimeMs - fs.statSync(path.join(DIR, b)).mtimeMs) : [];
  if (!files.length) {
    console.error(`No logs in ${DIR}. On the main account: bash /Users/Shared/Lethe-send-logs.sh`);
    process.exit(1);
  }
  file = path.join(DIR, files[files.length - 1]);
}
const text = fs.readFileSync(file, 'utf8');
if (raw) {
  process.stdout.write(text);
  process.exit(0);
}

const lines = text.split('\n').filter(Boolean).flatMap((l) => {
  try { return [JSON.parse(l)]; } catch { return []; }
});
console.log(`${file}: ${lines.length} lines\n`);

const stats = (xs) => {
  if (!xs.length) return '-';
  const s = [...xs].sort((a, b) => a - b);
  const p = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return `n=${s.length} median=${p(0.5)}ms p90=${p(0.9)}ms max=${s[s.length - 1]}ms`;
};

const sessions = new Map();
for (const l of lines) {
  if (!sessions.has(l.s)) sessions.set(l.s, []);
  sessions.get(l.s).push(l);
}
for (const [id, ev] of sessions) {
  const start = ev.find((e) => e.ev === 'start');
  console.log(`== session ${id}  ${ev[0].t}  ${start ? `version ${start.version}` : ''}`);
  for (const e of ev.filter((x) => x.ev === 'opened')) console.log(`  opened: ${e.pages} pages, ${(e.bytes / 1e6).toFixed(1)} MB, ${e.ms} ms (encrypted=${e.encrypted} signed=${e.signed})`);
  for (const e of ev.filter((x) => ['workers-start', 'open', 'warm', 'open-failed', 'apply-error', 'error'].includes(x.ev))) {
    console.log(`  ${e.ev}: ${e.ms ?? ''}${e.ms !== undefined ? ' ms' : ''} ${e.error ?? e.message ?? ''}`.trimEnd());
  }
  console.log(`  render: ${stats(ev.filter((x) => x.ev === 'render').map((x) => x.ms))}`);
  console.log(`  chars:  ${stats(ev.filter((x) => x.ev === 'chars' || x.ev === 'words').map((x) => x.ms))}`);
  const late = ev.filter((x) => x.ev === 'chars-late' || x.ev === 'words-late');
  if (late.length) console.log(`  page text arrived after a drag started: ${late.length}×`);
  const dups = ev.filter((x) => x.ev === 'dup');
  if (dups.length) console.log(`  dup:    ${stats(dups.map((x) => x.ms))} (max ${Math.max(...dups.map((x) => x.marks))} marks)`);
  const finds = ev.filter((x) => x.ev === 'find');
  if (finds.length) console.log(`  find:   ${stats(finds.map((x) => x.ms))}`);
  for (const a of ev.filter((x) => x.ev === 'apply')) {
    const i = ev.indexOf(a);
    const after = ev.slice(i + 1);
    const g = after.find((x) => x.ev === 'gate' || x.ev === 'apply-error');
    const steps = after.slice(0, g ? after.indexOf(g) : undefined).filter((x) => x.ev === 'step');
    console.log(`  apply (${a.mode}${a.dpi ? ` ${a.dpi} dpi` : ''}, ${a.pages} pages, ${a.text} text + ${a.area} box marks):`);
    const timings = after.slice(0, g ? after.indexOf(g) : undefined).filter((x) => x.ev === 'timing');
    const sl = timings.find((x) => x.what === 'search-list');
    if (sl) console.log(`    before counts (search list): ${sl.ms} ms`);
    const other = timings.filter((x) => x.what !== 'search-list');
    if (other.length) console.log(`    timings: ${other.map((x) => `${x.what} ${x.ms}`).join(' · ')} ms`);
    console.log(`    steps: ${steps.map((s) => `${s.step}${s.state === 'failed' ? '✗' : ''} ${s.ms}`).join(' · ')} ms`);
    if (g?.ev === 'gate') console.log(`    gate: ${g.passed ? 'PASSED' : `FAILED (${g.failed})`} in ${g.ms} ms`);
    const restart = after.slice(0, g ? after.indexOf(g) : undefined).find((x) => x.ev === 'mupdf-restart');
    if (restart) console.log(`    MuPDF restarted first: ${restart.ms} ms`);
    const mem = g ? after.slice(after.indexOf(g)).find((x) => x.ev === 'mem' || x.ev === 'apply') : undefined;
    if (mem?.ev === 'mem') console.log(`    memory after (MB): MuPDF heap ${mem.mupdfHeapMB}, holds ${mem.mupdfHeldMB} · pdf.js holds ${mem.pdfjsHeldMB} · PDFium heap ${mem.pdfiumHeapMB}, holds ${mem.pdfiumHeldMB}`);
    if (g?.ev === 'apply-error') console.log(`    error: ${g.error}`);
    const details = after.slice(0, after.findIndex((x) => x.ev === 'apply') >>> 0).filter((x) => x.ev === 'gate-detail');
    for (const d of details.slice(0, 20)) console.log(`    ${d.check} p${(d.page ?? -1) + 1} ${d.engine ?? ''} ${d.region ? `[${d.region.join(', ')}]` : ''} ${d.message ?? `(+${d.more} more)`}`);
  }
  const dl = ev.filter((x) => x.ev === 'download');
  if (dl.length) {
    const anyway = dl.filter((x) => x.anyway);
    const confirmed = dl.filter((x) => x.confirmed);
    console.log(`  downloads: ${dl.length}${anyway.length ? ` (${anyway.length} save anyway${confirmed.length ? `, ${confirmed.length} past failed checks ${confirmed.map((x) => x.failed).join(', ')}` : ''})` : ''}`);
  }
  console.log();
}
