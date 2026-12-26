// The Lethe UI (SPEC §4). Plain TypeScript + DOM.

import { h, s, icon, clear, formatBytes } from './dom';
import { canSaveLog, saveLog, log, timed } from '../log';
import { sizeNotice } from './size';
import { connect, stop } from '../workers/rpc';
import type { Engines } from '../pipeline/engines';
import type { MupdfEngine } from '../engines/mupdf/engine';
import type { PdfjsEngine } from '../engines/pdfjs';
import type { PdfiumEngine } from '../engines/pdfium';
import { openDocument, redactAndVerify } from '../pipeline/run';
import type { StepId } from '../gate/gate';
import { ENGINE_NAMES } from '../gate/gate';
import type { Char, EngineId, GateResult, Mark, PageInfo, PdfQuad, PdfRect } from '../model/types';
import type { OpenInfo } from '../engines/mupdf/flatten';
import { pageQuadToUser, screenRectToUser } from '../model/coords';
import { quadBBox, quadsIntersect, rectToQuad, transformQuad, normRect } from '../model/geometry';

type Phase = 'empty' | 'opening' | 'password' | 'editing' | 'applying' | 'passed' | 'failed';
type StepState = 'pending' | 'active' | 'done' | 'failed';
type TextDrag = { kind: 'text'; page: number; down: [number, number]; at: [number, number]; chars: Char[] | null; anchor: number; current: number; ended: boolean; markId?: string };
/** One text line of a page: its bounding box and the indexes of its characters. */
type TextLine = { x0: number; y0: number; x1: number; y1: number; idx: number[] };
type BoxDrag = { kind: 'box'; page: number; x0: number; y0: number; x1: number; y1: number };
type Drag = TextDrag | BoxDrag;

const STEP_LABELS: Record<StepId, string> = {
  redact: 'Redacting',
  clean: 'Cleaning',
  rasterise: 'Making page images',
  'text-mupdf': 'Checking text · MuPDF',
  'text-pdfjs': 'Checking text · pdf.js',
  'text-pdfium': 'Checking text · PDFium',
  pixels: 'Checking pixels',
  structure: 'Checking structure',
  unchanged: 'Checking nothing else changed',
  visual: 'Checking page images',
};

const MAX_TRADEOFFS = 'Maximum protection: pages become pictures.\n• No selectable text\n• Larger files\n• No screen readers';

/** One set of engine workers per document; terminated (memory and all) when the document closes. */
class Workers {
  private constructor(readonly engines: Engines, private workers: Worker[]) {}

  static async start(): Promise<Workers> {
    const w1 = new Worker(new URL('../workers/mupdf.worker.ts', import.meta.url), { type: 'module', name: 'mupdf' });
    const w2 = new Worker(new URL('../workers/pdfjs.worker.ts', import.meta.url), { type: 'module', name: 'pdfjs' });
    const w3 = new Worker(new URL('../workers/pdfium.worker.ts', import.meta.url), { type: 'module', name: 'pdfium' });
    const [mupdf, pdfjs, pdfium] = await Promise.all([connect<MupdfEngine>(w1), connect<PdfjsEngine>(w2), connect<PdfiumEngine>(w3)]);
    return new Workers({ mupdf, pdfjs, pdfium }, [w1, w2, w3]);
  }

  /**
   * A fresh MuPDF worker (a new, empty 2 GB heap) with the working copy reloaded. MuPDF's
   * heap never shrinks and fragments on very large files; used once after it runs out.
   */
  async restartMupdf(working: Uint8Array): Promise<void> {
    if (this.workers[0]) stop(this.workers[0]);
    const w = new Worker(new URL('../workers/mupdf.worker.ts', import.meta.url), { type: 'module', name: 'mupdf' });
    this.workers[0] = w;
    this.engines.mupdf = await connect<MupdfEngine>(w);
    await this.engines.mupdf.load('working', working); // copied by the call
  }

  terminate(): void {
    for (const w of this.workers) stop(w);
    this.workers = [];
  }
}

/** MuPDF (WebAssembly) ran out of memory: its messages are "malloc (N bytes) failed" and similar. */
const OUT_OF_MEMORY = /\b(malloc|realloc|calloc)\b.*\bfailed\b|out of memory/i;
/** Files this large may get a fresh MuPDF worker before a run (see RESTART_HEAP_MB). */
const LARGE_FILE = 64e6;
/**
 * Restart MuPDF before a run on a large file only when its heap is above this (it never shrinks;
 * the limit is 2 GB). Restarting every run left old heaps for WebKit to reclaim and slowed later
 * runs (owner's log 2026-12-19); since Check E skips unchanged pages, a run on a 193 MB file
 * peaks near 0.87 GB and the heap is reused run after run.
 */
const RESTART_HEAP_MB = 1000;
const isOutOfMemory = (gate: GateResult) => gate.checks.some((c) => c.details.some((d) => OUT_OF_MEMORY.test(d.message)));

/** The original file is not kept once the working copy exists (SPEC_C C5.1): it is never read again. */
type Doc = { name: string; working: Uint8Array; pages: PageInfo[]; info: OpenInfo };
type Result = { gate: GateResult; output: Uint8Array; name: string };
/** How a save ended, from the app's download handler: the name in ~/Downloads and its size on disk. */
type DownloadDone = { ok: boolean; name: string | null; bytes: number | null };
/** No word from the app's download handler after this long: say so. */
const SAVE_TIMEOUT_MS = 20_000;

let idSeq = 0;
const newId = () => `m${Date.now().toString(36)}${(idSeq++).toString(36)}`;

export class App {
  private phase: Phase = 'empty';
  /** Redact & verify runs since the MuPDF worker was (re)started. */
  private mupdfRuns = 0;
  /** "Redact the rest": the confirmation is showing under a failed result. */
  private confirmLeaveOut = false;
  /** Marks the user chose to leave unredacted for the current result (labels, shown in it). */
  private leftOut: string[] = [];
  /**
   * The user clicked "Accept redaction" on the current failed result: it then offers the normal
   * Download, like a pass (owner, 2026-12-19: one click, no separate confirmation; the failure
   * list above it already says what was found).
   */
  private accepted = false;
  /**
   * Failures the user has accepted in this document (check, mark, page, region): a later run
   * whose failures are all among them is accepted without asking again (owner, 2026-12-21).
   */
  private acceptedFailures = new Set<string>();
  /** Save log status in the top bar, cleared after a few seconds. */
  private logStatus = '';
  private logStatusTimer = 0;
  private workers: Workers | null = null;
  private doc: Doc | null = null;
  private pendingFile: { name: string; bytes: Uint8Array } | null = null;
  /** Counts opened files, so a slow read of an earlier one is dropped. */
  private openSeq = 0;
  private passwordError = false;
  private openError = '';
  private marks: Mark[] = [];
  private selected: string | null = null;
  private tool: 'text' | 'box' = 'text';
  private page = 0;
  private zoom = 1;
  private maximum = false;
  private dpi: 200 | 300 = 200;
  private steps = new Map<StepId, StepState>();
  private result: Result | null = null;
  private highlight: { page: number; rect: PdfRect } | null = null;
  private duplicates: Record<string, number> = {};
  private chars = new Map<number, Char[]>();
  private lineCache = new WeakMap<Char[], TextLine[]>();
  private findStatus = '';
  private showHelp = false;

  // Elements
  private fileInput = h('input', { type: 'file', accept: 'application/pdf,.pdf', class: 'sr-only', tabindex: -1, 'aria-hidden': 'true' });
  private fileNameEl = h('span', { class: 'file-name' });
  private toolText = h('button', { type: 'button', 'aria-pressed': 'true', title: 'Select text (T)' }, icon('text'), 'Text');
  private toolBox = h('button', { type: 'button', 'aria-pressed': 'false', title: 'Draw box (B)' }, icon('box'), 'Box');
  private searchInput = h('input', { type: 'search', placeholder: 'Find & mark all', 'aria-label': 'Find and mark all', autocomplete: 'off', spellcheck: 'false' });
  private readout = h('span', { class: 'readout num', 'aria-live': 'polite' });
  private rail = h('nav', { class: 'rail', 'aria-label': 'Pages' });
  private canvasWrap = h('main', { class: 'canvas-wrap' });
  private stage = h('div', { class: 'stage' });
  private panel = h('aside', { class: 'panel', 'aria-label': 'Marks' });
  private pageEl = h('div', { class: 'page' });
  private renderCanvas = h('canvas', { class: 'render' });
  private overlay = s('svg', { class: 'overlay' });
  private helpEl = h('div', { class: 'help' });
  private renderToken = 0;
  /**
   * What the page canvas shows, and what the render in flight will show: the bitmap depends
   * only on the document, the page and the scale, so other redraws skip the worker (SPEC_C C6).
   */
  private shownKey: string | null = null;
  private pendingKey: string | null = null;
  private resizeTimer = 0;
  /** Page-space quads per mark id (marks never change once made). */
  private quadCache = new Map<string, PdfQuad[]>();
  private thumbs: HTMLCanvasElement[] = [];
  private dupTimer = 0;

  /** The last save from a result: shown in the report until the result is left. */
  private save: { state: 'saving'; bytes: number } | { state: 'saved'; name: string } | { state: 'failed'; why: string } | null = null;
  private saveTimer = 0;

  constructor(private root: HTMLElement) {}

  mount(): void {
    // Lethe.app's download handler calls this when a save ends (src-tauri/src/main.rs).
    (window as unknown as { __letheDownloadDone: (r: DownloadDone) => void }).__letheDownloadDone = (r) => this.downloadDone(r);
    const topbar = h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('div', { class: 'logo', 'aria-hidden': 'true' }), h('span', { class: 'brand-name' }, 'Lethe'), h('span', { class: 'brand-sep', 'aria-hidden': 'true' }, '/'), this.fileNameEl),
      h('div', { class: 'toggle', role: 'group', 'aria-label': 'Tool' }, this.toolText, this.toolBox),
      h('div', { class: 'top-right' },
        h('label', { class: 'search' }, icon('search', 14), this.searchInput),
        this.readout,
        canSaveLog() ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Save log', title: 'Save log to /Users/Shared/Lethe-logs', onclick: () => void this.saveLogNow() }, icon('log', 16)) : null,
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Help', title: 'Help: Terminal commands', onclick: () => { this.showHelp = true; this.renderHelp(); } }, icon('help', 16)),
        h('button', { type: 'button', class: 'icon-btn open-btn', 'aria-label': 'Open a PDF (⌘O)', title: 'Open a PDF (⌘O)', onclick: () => this.fileInput.click() }, icon('open', 16)),
      ),
    );
    this.pageEl.append(this.renderCanvas, this.overlay);
    this.canvasWrap.append(this.stage);
    const body = h('div', { class: 'body' }, this.rail, this.canvasWrap, this.panel);
    this.root.append(h('div', { class: 'app' }, topbar, body, this.fileInput), this.helpEl);
    this.helpEl.hidden = true;

    this.toolText.addEventListener('click', () => this.setTool('text'));
    this.toolBox.addEventListener('click', () => this.setTool('box'));
    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (f) void this.openFile(f);
    });
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void this.findAndMark(this.searchInput.value); }
      if (e.key === 'Escape') { this.searchInput.value = ''; this.findStatus = ''; this.renderTop(); this.searchInput.blur(); }
    });
    this.wirePointer();
    this.wireDrop();
    window.addEventListener('keydown', (e) => this.onKey(e));
    // SPEC_B B4.3: no default context menu (WebKit's offers Search with Google, Look Up, Share).
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('resize', () => {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => { if (this.doc) void this.renderPage(); }, 100);
    });
    this.render();
  }

  // ---------- state helpers ----------

  /** Marks can be changed while editing and on a result: changing them discards the result. */
  private get editable(): boolean { return this.phase === 'editing' || this.phase === 'passed' || this.phase === 'failed'; }

  private setTool(t: 'text' | 'box'): void {
    this.tool = t;
    this.renderTop();
    this.pageEl.classList.toggle('tool-text', t === 'text');
    this.pageEl.classList.toggle('tool-box', t === 'box');
  }

  private marksChanged(): void {
    if (this.phase === 'passed' || this.phase === 'failed') this.leaveResult('mark-change');
    this.result = null;
    this.render();
    window.clearTimeout(this.dupTimer);
    this.dupTimer = window.setTimeout(() => void this.refreshDuplicates(), 250);
  }

  private async refreshDuplicates(): Promise<void> {
    if (!this.workers || !this.doc) return;
    const marks = this.marks.slice();
    try {
      const t0 = performance.now();
      const d = await this.workers.engines.mupdf.unmarkedDuplicates('working', marks);
      log('dup', { marks: marks.length, ms: Math.round(performance.now() - t0) });
      if (marks.length === this.marks.length) { this.duplicates = d; this.renderPanel(); }
    } catch { /* non-essential */ }
  }

  private cssScale(): number {
    if (!this.doc) return 1;
    const info = this.doc.pages[this.page];
    const avail = Math.max(200, this.canvasWrap.clientWidth - 48);
    return (Math.min(600, avail) / info.width) * this.zoom;
  }

  // ---------- open / close ----------

  private closeDocument(): void {
    this.workers?.terminate();
    this.workers = null;
    this.doc = null;
    this.marks = [];
    this.selected = null;
    this.result = null;
    this.highlight = null;
    this.duplicates = {};
    this.chars.clear();
    this.quadCache.clear();
    this.shownKey = null;
    this.pendingKey = null;
    this.renderToken++;
    this.thumbs = [];
    this.steps.clear();
    this.confirmLeaveOut = false;
    this.leftOut = [];
    this.accepted = false;
    this.acceptedFailures.clear();
    this.save = null;
    window.clearTimeout(this.saveTimer);
    this.page = 0;
    this.zoom = 1;
    this.maximum = false; // not persisted (§4.4)
    this.dpi = 200;
    this.findStatus = '';
    this.searchInput.value = '';
    const ctx = this.renderCanvas.getContext('2d');
    ctx?.clearRect(0, 0, this.renderCanvas.width, this.renderCanvas.height);
  }

  async openFile(file: File): Promise<void> {
    const busy = () => this.phase === 'applying';
    if (busy()) return;
    const seq = ++this.openSeq;
    const bytes = new Uint8Array(await timed('read-file', { bytes: file.size }, () => file.arrayBuffer()));
    if (seq !== this.openSeq || busy()) return; // another file was chosen, or a run started, meanwhile
    this.closeDocument();
    this.pendingFile = { name: file.name, bytes };
    await this.tryOpen();
  }

  private async tryOpen(password?: string): Promise<void> {
    const f = this.pendingFile;
    if (!f) return;
    /** Another file was opened meanwhile: the document, workers and phase are now that one's. */
    let opened = false;
    const superseded = () => !opened && this.pendingFile !== f;
    this.phase = 'opening';
    this.openError = '';
    this.render();
    try {
      const t0 = performance.now();
      if (!this.workers) {
        const started = await timed('workers-start', {}, () => Workers.start());
        if (superseded()) { started.terminate(); return; }
        this.workers = started;
      }
      const workers = this.workers;
      const r = await timed('open', { bytes: f.bytes.length, password: password !== undefined }, () => openDocument(workers.engines, f.bytes, password));
      if (superseded()) return;
      if (!r.ok) {
        log('needs-password', { retry: password !== undefined });
        this.passwordError = password !== undefined;
        this.phase = 'password';
        this.render();
        return;
      }
      const pages = await workers.engines.mupdf.pageInfos('working');
      if (superseded()) return;
      if (!pages.length) throw new Error('This PDF has no pages.');
      this.doc = { name: f.name, working: r.working, pages, info: r.info };
      opened = true;
      this.mupdfRuns = 0;
      log('opened', {
        ms: Math.round(performance.now() - t0), pages: pages.length, bytes: f.bytes.length, workingBytes: r.working.length,
        encrypted: r.info.encrypted, signed: r.info.signed, hiddenRemoved: r.info.hiddenContentRemoved, outsidePages: r.info.outsidePages,
        sizes: [...new Set(pages.map((p) => `${Math.round(p.width)}x${Math.round(p.height)}`))].join(' '),
      });
      this.pendingFile = null;
      this.passwordError = false;
      this.phase = 'editing';
      this.render();
      void this.renderThumbs();
      // Warm the verifier engines (pdf.js starts cold): their text of the working copy is
      // cached for the gate's "before" counts, so the first Redact & verify isn't slower.
      void timed('warm', {}, () => Promise.all([workers.engines.pdfjs.pageTexts('working'), workers.engines.pdfium.pageTexts('working')])).catch(() => {});
    } catch (e) {
      if (superseded()) return;
      this.closeDocument();
      this.pendingFile = null;
      this.phase = 'empty';
      this.openError = `Could not open this file: ${e instanceof Error ? e.message : String(e)}`;
      log('open-failed', { error: e instanceof Error ? e.message : String(e) });
      this.render();
    }
  }

  // ---------- marking ----------

  private async pageChars(page: number): Promise<Char[]> {
    let c = this.chars.get(page);
    if (!c) {
      const t0 = performance.now();
      c = await this.workers!.engines.mupdf.charsOn('working', page);
      log('chars', { page, n: c.length, ms: Math.round(performance.now() - t0) });
      this.chars.set(page, c);
    }
    return c;
  }

  /** The text lines of a page (cached per character list). */
  private textLines(chars: Char[]): TextLine[] {
    let lines = this.lineCache.get(chars);
    if (lines) return lines;
    const byLine = new Map<number, TextLine>();
    chars.forEach((ch, i) => {
      if (/\s/.test(ch.c)) { byLine.get(ch.line)?.idx.push(i); return; }
      const b = quadBBox(ch.quad);
      const l = byLine.get(ch.line);
      if (!l) byLine.set(ch.line, { ...b, idx: [i] });
      else { l.x0 = Math.min(l.x0, b.x0); l.y0 = Math.min(l.y0, b.y0); l.x1 = Math.max(l.x1, b.x1); l.y1 = Math.max(l.y1, b.y1); l.idx.push(i); }
    });
    lines = [...byLine.values()].filter((l) => Number.isFinite(l.x0));
    this.lineCache.set(chars, lines);
    return lines;
  }

  /**
   * The character a pointer position selects: the nearest text line (vertically first),
   * then the character under the pointer on it, or the first/last one if the pointer is
   * beyond the line. `strict`: -1 unless the pointer is close to text (to start a drag).
   */
  private hitChar(chars: Char[], x: number, y: number, strict: boolean): number {
    const lines = this.textLines(chars);
    let best: TextLine | null = null, bestScore = Infinity, bestDx = 0, bestDy = 0;
    for (const l of lines) {
      const dy = y < l.y0 ? l.y0 - y : y > l.y1 ? y - l.y1 : 0;
      const dx = x < l.x0 ? l.x0 - x : x > l.x1 ? x - l.x1 : 0;
      const score = dy * 4 + dx;
      if (score < bestScore) { bestScore = score; best = l; bestDx = dx; bestDy = dy; }
    }
    if (!best) return -1;
    const k = this.cssScale();
    if (strict && (bestDy > 6 / k + 2 || bestDx > 14 / k + 4)) return -1;
    const visible = best.idx.filter((i) => !/\s/.test(chars[i].c));
    let pick = visible[0], pickD = Infinity;
    for (const i of best.idx) {
      const b = quadBBox(chars[i].quad);
      const d = x < b.x0 ? b.x0 - x : x > b.x1 ? x - b.x1 : 0;
      if (d < pickD) { pickD = d; pick = i; }
    }
    return pick;
  }

  /** A text mark from a run of characters (reading order): one quad per line, spaces trimmed. */
  private markFromChars(page: number, run: Char[]): Extract<Mark, { kind: 'text' }> | null {
    if (!this.doc) return null;
    const info = this.doc.pages[page];
    const quads: PdfQuad[] = [];
    const texts: string[] = [];
    let start = 0;
    for (let i = 1; i <= run.length; i++) {
      if (i < run.length && run[i].line === run[start].line) continue;
      const seg = run.slice(start, i);
      start = i;
      let a = 0, b = seg.length - 1;
      while (a <= b && /\s/.test(seg[a].c)) a++;
      while (b >= a && /\s/.test(seg[b].c)) b--;
      if (a > b) continue;
      const qa = seg[a].quad, qb = seg[b].quad;
      quads.push(pageQuadToUser(info, [qa[0], qa[1], qb[2], qb[3], qa[4], qa[5], qb[6], qb[7]]));
      texts.push(seg.slice(a, b + 1).map((c) => c.c).join(''));
    }
    if (!quads.length) return null;
    return { id: newId(), kind: 'text', page, quads, text: texts.join(' ') };
  }

  /** Page-space quads of a mark, for overlap tests and drawing. */
  private markPageQuads(m: Mark): PdfQuad[] {
    let q = this.quadCache.get(m.id);
    if (!q) {
      const t = this.doc!.pages[m.page].transform;
      q = m.kind === 'text' ? m.quads.map((x) => transformQuad(t, x)) : [transformQuad(t, rectToQuad(normRect(m.rect)))];
      this.quadCache.set(m.id, q);
    }
    return q;
  }

  private async findAndMark(term: string): Promise<void> {
    if (!this.editable || !this.workers || !term.trim()) return;
    const t0 = performance.now();
    const hits = await this.workers.engines.mupdf.findAll('working', term);
    // Page-space quads of the existing marks, by page, built once; each accepted hit joins
    // it, so later hits are tested against it too (SPEC_C C6).
    const taken = new Map<number, PdfQuad[]>();
    for (const m of this.marks) { const l = taken.get(m.page); if (l) l.push(...this.markPageQuads(m)); else taken.set(m.page, [...this.markPageQuads(m)]); }
    let added = 0;
    for (const hit of hits) {
      const t = this.doc!.pages[hit.page].transform;
      const pq = hit.quads.map((q) => transformQuad(t, q));
      const onPage = taken.get(hit.page) ?? [];
      if (onPage.some((a) => pq.some((b) => quadsIntersect(a, b)))) continue;
      const m: Mark = { id: newId(), kind: 'text', page: hit.page, quads: hit.quads, text: hit.text };
      this.marks.push(m);
      this.quadCache.set(m.id, pq);
      onPage.push(...pq);
      taken.set(hit.page, onPage);
      added++;
    }
    this.findStatus = hits.length ? `${added} marked` : 'No matches';
    log('find', { hits: hits.length, added, ms: Math.round(performance.now() - t0) });
    if (added) {
      const first = this.marks[this.marks.length - added];
      this.selected = first.id;
      if (first.page !== this.page) { this.page = first.page; void this.renderPage(); }
    }
    this.marksChanged();
  }

  private async markAllLike(m: Mark): Promise<void> {
    if (m.kind !== 'text') return;
    await this.findAndMark(m.text);
  }

  /** A mark's label in the side panel: never the redacted text itself (owner, 2026-12-17). */
  private markLabel(m: Mark): string {
    if (m.kind === 'area') return 'Box';
    const n = m.text.replace(/\s/g, '').length;
    const lines = m.quads.length > 1 ? `, ${m.quads.length} lines` : '';
    return `Text · ${n} character${n === 1 ? '' : 's'}${lines}`;
  }

  private removeMark(id: string): void {
    this.marks = this.marks.filter((m) => m.id !== id);
    this.quadCache.delete(id);
    if (this.selected === id) this.selected = null;
    this.marksChanged();
  }

  private selectMark(id: string): void {
    const m = this.marks.find((x) => x.id === id);
    if (!m) return;
    this.selected = id;
    if (m.page !== this.page) { this.page = m.page; void this.renderPage(); }
    this.render();
  }

  // ---------- pointer interaction ----------

  private toPage(e: PointerEvent): [number, number] {
    const r = this.pageEl.getBoundingClientRect();
    const k = this.cssScale();
    return [(e.clientX - r.left) / k, (e.clientY - r.top) / k];
  }

  private wirePointer(): void {
    // Tracking starts on pointerdown, synchronously: the page's words are normally already
    // loaded (renderPage prefetches them); if not, the drag keeps the pointer positions and
    // resolves them when the words arrive, so no movement and no release is lost.
    let drag: Drag | null = null;
    const resolve = (d: TextDrag) => {
      if (!d.chars) return;
      if (d.anchor < 0) d.anchor = this.hitChar(d.chars, d.down[0], d.down[1], true);
      if (d.anchor >= 0) d.current = this.hitChar(d.chars, d.at[0], d.at[1], false);
    };
    const finish = (d: Drag) => {
      if (!this.doc || d.page !== this.page) return;
      if (d.kind === 'text') {
        resolve(d);
        if (!d.chars || d.anchor < 0) {
          if (d.markId) this.selectMark(d.markId);
          this.drawOverlay(null);
          return;
        }
        const [a, b] = [Math.min(d.anchor, d.current), Math.max(d.anchor, d.current)];
        const m = this.markFromChars(d.page, d.chars.slice(a, b + 1));
        if (m) this.addTextMark(m);
      } else {
        const k = this.cssScale();
        const r = normRect({ x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 });
        if (r.x1 - r.x0 >= 3 / k && r.y1 - r.y0 >= 3 / k) {
          const rect = screenRectToUser(this.doc.pages[d.page], 1, r);
          const m: Mark = { id: newId(), kind: 'area', page: d.page, rect };
          this.marks.push(m);
          this.selected = m.id;
          log('mark', { kind: 'area', page: d.page, w: Math.round(rect.x1 - rect.x0), h: Math.round(rect.y1 - rect.y0) });
        }
      }
      this.marksChanged();
    };
    this.pageEl.addEventListener('pointerdown', (e) => {
      if (!this.editable || e.button !== 0) return;
      const markId = (e.target as Element).closest?.('[data-mark]')?.getAttribute('data-mark') ?? undefined;
      const [x, y] = this.toPage(e);
      this.pageEl.setPointerCapture(e.pointerId);
      if (this.tool === 'box') {
        drag = { kind: 'box', page: this.page, x0: x, y0: y, x1: x, y1: y };
        this.drawOverlay(drag);
        return;
      }
      const d: TextDrag = { kind: 'text', page: this.page, down: [x, y], at: [x, y], chars: this.chars.get(this.page) ?? null, anchor: -1, current: -1, ended: false, markId };
      drag = d;
      if (!d.chars) {
        const t0 = performance.now();
        void this.pageChars(d.page).then((c) => {
          d.chars = c;
          log('chars-late', { page: d.page, ms: Math.round(performance.now() - t0) });
          if (d.ended) finish(d);
          else if (drag === d) { resolve(d); this.drawOverlay(d); }
        });
      }
      resolve(d);
      this.drawOverlay(d);
    });
    // Drawn on every move: browsers already deliver pointermove at most once per frame, and
    // a requestAnimationFrame throttle (SPEC_C C6.3) only added a frame of lag (log §18).
    this.pageEl.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const [x, y] = this.toPage(e);
      if (drag.kind === 'text') { drag.at = [x, y]; resolve(drag); } else { drag.x1 = x; drag.y1 = y; }
      this.drawOverlay(drag);
    });
    this.pageEl.addEventListener('pointerup', () => {
      const d = drag;
      drag = null;
      if (!d) return;
      if (d.kind === 'text' && !d.chars) { d.ended = true; return; } // finished when the characters arrive
      finish(d);
    });
    this.pageEl.addEventListener('pointercancel', () => { drag = null; this.drawOverlay(null); });
  }

  /** A new text mark replaces any text marks it overlaps (so re-selecting adjusts a mark). */
  private addTextMark(m: Extract<Mark, { kind: 'text' }>): void {
    const t = this.doc!.pages[m.page].transform;
    const pq = m.quads.map((q) => transformQuad(t, q));
    const hits = this.marks.filter((x) => x.page === m.page && this.markPageQuads(x).some((a) => pq.some((b) => quadsIntersect(a, b))));
    if (hits.some((x) => x.kind === 'area')) {
      this.findStatus = 'That overlaps a box mark: remove the box first';
      this.renderTop();
      return;
    }
    const gone = new Set(hits.map((x) => x.id));
    this.marks = this.marks.filter((x) => !gone.has(x.id));
    for (const id of gone) this.quadCache.delete(id);
    this.marks.push(m);
    this.selected = m.id;
    this.findStatus = '';
    log('mark', { kind: 'text', page: m.page, chars: m.text.length, lines: m.quads.length, replaced: gone.size });
  }

  private wireDrop(): void {
    const over = (on: boolean) => this.canvasWrap.querySelector('.dropzone')?.classList.toggle('over', on);
    window.addEventListener('dragover', (e) => { e.preventDefault(); over(true); });
    window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) over(false); });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      over(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) void this.openFile(f);
    });
  }

  private onKey(e: KeyboardEvent): void {
    const mod = e.metaKey || e.ctrlKey;
    const typing = (e.target as HTMLElement)?.tagName === 'INPUT';
    if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); this.fileInput.click(); return; }
    if (this.showHelp && e.key === 'Escape') { this.showHelp = false; this.renderHelp(); return; }
    if (!this.doc || typing) return;
    if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); this.setZoom(this.zoom * 1.25); return; }
    if (mod && e.key === '-') { e.preventDefault(); this.setZoom(this.zoom / 1.25); return; }
    if (mod && e.key === '0') { e.preventDefault(); this.setZoom(1); return; }
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); this.searchInput.focus(); return; }
    if (mod) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === 'ArrowDown') { e.preventDefault(); this.goto(this.page + 1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || e.key === 'ArrowUp') { e.preventDefault(); this.goto(this.page - 1); }
    else if (e.key === 't' && this.editable) this.setTool('text');
    else if (e.key === 'b' && this.editable) this.setTool('box');
    else if ((e.key === 'Delete' || e.key === 'Backspace') && this.editable && this.selected) { e.preventDefault(); this.removeMark(this.selected); }
    else if (e.key === 'Escape') { this.selected = null; this.highlight = null; this.render(); }
  }

  private setZoom(z: number): void {
    this.zoom = Math.min(4, Math.max(0.25, z));
    void this.renderPage();
    this.renderTop();
  }

  private goto(p: number): void {
    if (!this.doc) return;
    const n = Math.min(this.doc.pages.length - 1, Math.max(0, p));
    if (n === this.page) return;
    this.page = n;
    void this.renderPage();
    this.renderTop();
    this.renderRail();
  }

  // ---------- apply ----------

  private async apply(): Promise<void> {
    if (!this.workers || !this.doc || !this.marks.length || this.phase !== 'editing') return;
    this.phase = 'applying';
    this.highlight = null;
    this.result = null;
    const marks = this.marks.slice();
    const order: StepId[] = this.maximum
      ? ['redact', 'clean', 'rasterise', 'text-mupdf', 'text-pdfjs', 'text-pdfium', 'pixels', 'structure', 'unchanged', 'visual']
      : ['redact', 'clean', 'text-mupdf', 'text-pdfjs', 'text-pdfium', 'pixels', 'structure', 'unchanged'];
    this.steps = new Map(order.map((sid) => [sid, 'pending' as StepState]));
    this.render();
    const t0 = performance.now();
    const stepStart = new Map<string, number>();
    log('apply', {
      mode: this.maximum ? 'maximum' : 'normal', dpi: this.maximum ? this.dpi : null, pages: this.doc.pages.length,
      text: this.marks.filter((m) => m.kind === 'text').length, area: this.marks.filter((m) => m.kind === 'area').length,
    });
    for (const m of this.marks) log('mark-geometry', { id: m.id, page: m.page, kind: m.kind, box: this.markPageQuads(m).flatMap((q) => { const b = quadBBox(q); return [b.x0, b.y0, b.x1, b.y1].map((v) => Math.round(v * 10) / 10); }) });
    const once = () => redactAndVerify(this.workers!.engines, marks, { mode: this.maximum ? 'maximum' : 'normal', dpi: this.dpi }, (ev) => {
      if (ev.state === 'active') stepStart.set(ev.step, performance.now());
      else log('step', { step: ev.step, state: ev.state, ms: Math.round(performance.now() - (stepStart.get(ev.step) ?? t0)) });
      this.steps.set(ev.step, ev.state);
      this.renderPanel();
    }, (what, ms) => log('timing', { what, ms }));
    // Out of memory (very large files): once, with a fresh MuPDF worker.
    const retry = async (why: string) => {
      log('oom-retry', { why: why.replace(/\d+/g, 'N'), bytes: this.doc!.working.length });
      this.steps = new Map(order.map((sid) => [sid, 'pending' as StepState]));
      this.renderPanel();
      await this.workers!.restartMupdf(this.doc!.working);
      this.chars.clear();
      this.mupdfRuns = 1;
      return once();
    };
    try {
      const heapMB = this.mupdfRuns > 0 && this.doc.working.length > LARGE_FILE ? (await this.workers!.engines.mupdf.memory()).heapMB : 0;
      if (heapMB > RESTART_HEAP_MB || heapMB < 0) {
        // MuPDF's heap never shrinks: start with a clean one when it is high (or unknown).
        await timed('mupdf-restart', { bytes: this.doc.working.length, heapMB }, () => this.workers!.restartMupdf(this.doc!.working));
        this.chars.clear();
        this.mupdfRuns = 0;
      }
      this.mupdfRuns++;
      let r;
      try {
        r = await once();
        if (isOutOfMemory(r.gate)) r = await retry('gate');
      } catch (e) {
        if (!OUT_OF_MEMORY.test(e instanceof Error ? e.message : String(e))) throw e;
        r = await retry('error');
      }
      log('gate', { passed: r.gate.passed, ms: Math.round(performance.now() - t0), outBytes: r.output.length, failed: r.gate.checks.filter((c) => !c.passed).map((c) => c.id).join(' ') });
      void this.logMemory();
      for (const c of r.gate.checks) {
        if (c.passed) continue;
        for (const d of c.details.slice(0, 40)) {
          const g = d.region ? [d.region.x0, d.region.y0, d.region.x1, d.region.y1].map((v) => Math.round(v * 10) / 10) : null;
          log('gate-detail', { check: c.id, page: d.page ?? null, engine: d.engine ?? null, mark: d.markId ?? null, region: g, message: d.message });
        }
        if (c.details.length > 40) log('gate-detail', { check: c.id, more: c.details.length - 40 });
      }
      if (!r.gate.passed) void this.logLayout(r.gate);
      const base = this.doc.name.replace(/\.pdf$/i, '');
      this.result = { gate: r.gate, output: r.output, name: `${base}_redacted${this.maximum ? '_max' : ''}.pdf` };
      this.phase = r.gate.passed ? 'passed' : 'failed';
      // Failures already accepted in this document are not asked about again (owner, 2026-12-21).
      if (!r.gate.passed && r.output.length && this.failureKeys(r.gate).every((k) => this.acceptedFailures.has(k))) {
        this.accepted = true;
        log('accept-carried', { failed: r.gate.checks.filter((c) => !c.passed).map((c) => c.id).join('') });
      }
    } catch (e) {
      this.result = {
        gate: { passed: false, mode: this.maximum ? 'maximum' : 'normal', perMarkCoverage: {}, checks: [{ id: 'C', name: 'Pipeline', passed: false, summary: 'Stopped', details: [{ message: OUT_OF_MEMORY.test(String(e instanceof Error ? e.message : e))
          ? `Not enough memory for this ${Math.round(this.doc.working.length / 1e6)} MB PDF. Split it first.`
          : `Redaction stopped: ${e instanceof Error ? e.message : String(e)}` }] }] },
        output: new Uint8Array(0),
        name: '',
      };
      this.phase = 'failed';
      log('apply-error', { ms: Math.round(performance.now() - t0), error: e instanceof Error ? e.message : String(e) });
    }
    // Marks that arrived during the run (a search or a drag still waiting for the page's text)
    // are not in this output, so, as with any mark change, the result is discarded.
    if (this.marks.length !== marks.length || this.marks.some((m, i) => m !== marks[i])) this.leaveResult('mark-change');
    this.render();
  }

  /** After a failed gate: the text-line boxes near each failure region (geometry only), to diagnose over-removal. */
  private async logLayout(gate: GateResult): Promise<void> {
    const regions = gate.checks.flatMap((c) => c.details).filter((d) => d.region && d.page !== undefined).slice(0, 20);
    for (const page of new Set(regions.map((d) => d.page!))) {
      const lines = new Map<number, PdfRect>(this.textLines(await this.pageChars(page)).map((l, i) => [i, l]));
      const near = (r: PdfRect, l: PdfRect) => l.x0 - 40 < r.x1 && l.x1 + 40 > r.x0 && l.y0 - 30 < r.y1 && l.y1 + 30 > r.y0;
      const pr = regions.filter((d) => d.page === page).map((d) => d.region!);
      const nearLines = [...lines.values()].filter((l) => pr.some((r) => near(r, l)));
      log('layout', { page, lines: nearLines.slice(0, 30).flatMap((l) => [l.x0, l.y0, l.x1, l.y1].map((v) => Math.round(v * 10) / 10)) });
    }
  }

  /**
   * Save the output. After a pass; or with `anyway` after a failed result the user accepted
   * ("Accept redaction"; owner, 2026-12-19: the user must always be able to override and save).
   */
  private download(anyway = false): void {
    const r = this.result;
    if (!r || !r.output.length) return;
    const ok = this.phase === 'passed' && r.gate.passed;
    const failed = anyway && this.phase === 'failed' && !r.gate.passed;
    const override = failed && this.accepted;
    if (!ok && !override) return;
    log('download', {
      bytes: r.output.length, max: this.maximum, anyway: override,
      ...(override ? { confirmed: true, failed: r.gate.checks.filter((c) => !c.passed).map((c) => c.id).join('') } : {}),
    });
    // Blob copies its parts: no extra copy of the output first.
    const url = URL.createObjectURL(new Blob([r.output as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }));
    const a = h('a', { href: url, download: r.name });
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    // In Lethe.app the download handler confirms the file on disk; a plain browser can't.
    if ('__TAURI_INTERNALS__' in window) {
      this.save = { state: 'saving', bytes: r.output.length };
      window.clearTimeout(this.saveTimer);
      this.saveTimer = window.setTimeout(() => {
        if (this.save?.state !== 'saving') return;
        log('download-done', { ok: false, why: 'timeout' });
        this.save = { state: 'failed', why: 'Lethe could not confirm the save. Check Downloads.' };
        this.renderPanel();
      }, SAVE_TIMEOUT_MS);
      this.renderPanel();
    }
  }

  /** The download handler's report: confirm only if the file on disk has the bytes we saved. */
  private downloadDone(r: DownloadDone): void {
    if (this.save?.state !== 'saving') return;
    window.clearTimeout(this.saveTimer);
    const expected = this.save.bytes;
    const sizeOk = r.bytes === expected;
    // The log gets no file name: only the " (n)" suffix added when the name was taken.
    log('download-done', { ok: r.ok, sizeOk, bytes: r.bytes, suffix: Number(/ \((\d+)\)\.[^.]*$/.exec(r.name ?? '')?.[1] ?? 0) });
    this.save = r.ok && sizeOk && r.name
      ? { state: 'saved', name: r.name }
      : { state: 'failed', why: !r.ok ? 'The file was not saved. Try again.' : `Saved file has the wrong size (${r.bytes ?? 0} of ${expected} bytes). Delete it and try again.` };
    this.renderPanel();
  }

  private saveNotice(): HTMLElement | null {
    const s = this.save;
    if (!s) return null;
    if (s.state === 'saving') return h('p', { class: 'notice', role: 'status' }, icon('download', 14), 'Saving…');
    if (s.state === 'saved') return h('p', { class: 'notice ok', role: 'status' }, icon('check', 14), h('span', {}, 'Saved to Downloads as ', h('strong', {}, s.name)));
    return h('p', { class: 'notice bad', role: 'alert' }, icon('x', 14), s.why);
  }

  /** After a run: each engine's heap and the documents it holds, in MB (numbers only). */
  private async logMemory(): Promise<void> {
    const e = this.workers?.engines;
    if (!e) return;
    try {
      const [mu, pj, pf] = await Promise.all([e.mupdf.memory(), e.pdfjs.memory(), e.pdfium.memory()]);
      log('mem', { mupdfHeapMB: mu.heapMB, mupdfHeldMB: mu.heldMB, pdfjsHeldMB: pj.heldMB, pdfiumHeapMB: pf.heapMB, pdfiumHeldMB: pf.heldMB });
    } catch { /* diagnostics only */ }
  }

  /** Leave a result (its output is discarded) and continue editing. */
  private leaveResult(why: 'mark-change' | 'setting' | 'left-out'): void {
    log('back-to-editing', { marks: this.marks.length, why });
    this.confirmLeaveOut = false;
    this.leftOut = [];
    this.accepted = false;
    this.phase = 'editing';
    this.result = null;
    this.save = null;
    window.clearTimeout(this.saveTimer);
    this.highlight = null;
    this.steps.clear();
  }

  /**
   * Change the mode or resolution. On a result this discards it and continues editing, as a
   * mark change does (the result was made with the old setting).
   */
  private changeSetting(apply: () => void): void {
    apply();
    if (this.phase === 'passed' || this.phase === 'failed') {
      this.leaveResult('setting');
      this.render();
    } else this.renderPanel();
  }

  // ---------- rendering ----------

  private render(): void {
    this.renderTop();
    this.renderRail();
    this.renderCanvasArea();
    this.renderPanel();
    this.renderHelp();
  }

  private renderTop(): void {
    this.fileNameEl.textContent = this.doc?.name ?? this.pendingFile?.name ?? '';
    const enabled = this.editable;
    this.toolText.disabled = !enabled;
    this.toolBox.disabled = !enabled;
    this.searchInput.disabled = !enabled;
    this.toolText.setAttribute('aria-pressed', String(this.tool === 'text'));
    this.toolBox.setAttribute('aria-pressed', String(this.tool === 'box'));
    this.readout.textContent = this.logStatus || (this.doc
      ? `${this.findStatus ? this.findStatus + ' · ' : ''}${this.page + 1} / ${this.doc.pages.length} · ${Math.round(this.zoom * 100)}%`
      : '');
  }

  /** One key per failure detail: check, mark, page and region (whole points), else the message. */
  private failureKeys(gate: GateResult): string[] {
    return gate.checks.filter((c) => !c.passed).flatMap((c) => (c.details.length ? c.details : [{ message: c.summary }]).map((d) => {
      const g = d.region ? [d.region.x0, d.region.y0, d.region.x1, d.region.y1].map((v) => Math.round(v)).join(',') : d.message;
      return `${c.id}|${d.markId ?? ''}|${d.page ?? ''}|${g}`;
    }));
  }

  private acceptRedaction(gate: GateResult): void {
    this.accepted = true;
    this.confirmLeaveOut = false;
    for (const k of this.failureKeys(gate)) this.acceptedFailures.add(k);
    log('accept-anyway', { failed: gate.checks.filter((c) => !c.passed).map((c) => c.id).join('') });
    this.renderPanel();
  }

  /**
   * The result's Download button. Lethe.app reports the save, so the button itself shows it:
   * "Saving…" (disabled), then "Saved" (owner, 2026-12-21: a first click looked like it did
   * nothing, as the notice sat at the top of a scrolled panel, so the file was saved twice).
   */
  private downloadButton(anyway: boolean): HTMLButtonElement {
    const st = this.save?.state;
    return h('button', { type: 'button', class: st === 'saved' ? 'secondary' : 'primary light', disabled: st === 'saving' ? true : undefined, onclick: () => this.download(anyway) },
      icon(st === 'saved' ? 'check' : 'download', 16), st === 'saving' ? 'Saving…' : st === 'saved' ? 'Saved · download again' : 'Download');
  }

  private async saveLogNow(): Promise<void> {
    let status: string;
    try {
      const name = await saveLog();
      status = name ? 'Log saved' : 'Log saved (nothing new)';
    } catch {
      status = 'Log not saved';
    }
    this.logStatus = status;
    this.renderTop();
    window.clearTimeout(this.logStatusTimer);
    this.logStatusTimer = window.setTimeout(() => { this.logStatus = ''; this.renderTop(); }, 3000);
  }

  private renderRail(): void {
    clear(this.rail);
    if (!this.doc) return;
    const counts = new Map<number, number>();
    for (const m of this.marks) counts.set(m.page, (counts.get(m.page) ?? 0) + 1);
    this.doc.pages.forEach((_info, i) => {
      const count = counts.get(i) ?? 0;
      let c = this.thumbs[i];
      if (!c) { c = h('canvas', { width: 1, height: 1 }); this.thumbs[i] = c; }
      const label = `Page ${i + 1}${count ? `, ${count} mark${count > 1 ? 's' : ''}` : ''}`;
      const btn = h('button', { type: 'button', class: `thumb${count ? ' has-marks' : ''}`, 'aria-label': label, title: label, 'aria-current': i === this.page ? 'page' : undefined, onclick: () => this.goto(i) },
        c,
        count ? h('span', { class: 'badge', 'aria-hidden': 'true' }, count) : null,
      );
      this.rail.append(btn);
    });
  }

  private async renderThumbs(): Promise<void> {
    const doc = this.doc, workers = this.workers;
    if (!doc || !workers) return;
    for (let i = 0; i < doc.pages.length; i++) {
      if (this.doc !== doc) return;
      const info = doc.pages[i];
      const scale = Math.min(52 / info.width, 68 / info.height) * Math.min(2, window.devicePixelRatio || 1);
      try {
        const r = await workers.engines.mupdf.render('working', i, scale);
        if (this.doc !== doc) return;
        const c = this.thumbs[i] ?? h('canvas');
        c.width = r.width;
        c.height = r.height;
        c.getContext('2d')!.putImageData(new ImageData(r.rgba as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
        this.thumbs[i] = c;
      } catch { /* a page that will not render shows as blank paper */ }
    }
    this.renderRail();
  }

  private renderCanvasArea(): void {
    clear(this.stage);
    if (this.phase === 'empty' || (this.phase === 'opening' && !this.doc)) {
      const zone = h('button', { type: 'button', class: 'dropzone', onclick: () => this.fileInput.click() },
        h('span', { class: 'big' }, this.phase === 'opening' ? 'Opening…' : 'Drop a PDF here, or press ⌘O'),
        h('span', { class: 'hint' }, 'Nothing on it leaves the laptop.'),
        this.openError ? h('span', { class: 'error-text' }, this.openError) : null,
      );
      this.stage.append(zone);
      return;
    }
    if (this.phase === 'password') {
      const input = h('input', { type: 'password', class: 'field', 'aria-label': 'Password', autocomplete: 'off' });
      const submit = () => void this.tryOpen(input.value);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
      this.stage.append(h('form', { class: 'dialog', onsubmit: (e: Event) => { e.preventDefault(); submit(); } },
        h('h2', {}, 'This PDF is password-protected'),
        h('p', {}, 'Enter its password. The redacted copy has none.'),
        input,
        this.passwordError ? h('span', { class: 'error-text', role: 'alert' }, 'That password did not open the file.') : null,
        h('button', { type: 'submit', class: 'primary' }, 'Open'),
      ));
      queueMicrotask(() => input.focus());
      return;
    }
    this.stage.append(this.pageEl);
    this.setTool(this.tool);
    void this.renderPage();
  }

  private async renderPage(): Promise<void> {
    if (!this.doc || !this.workers) return;
    const info = this.doc.pages[this.page];
    const k = this.cssScale();
    const dpr = window.devicePixelRatio || 1;
    this.pageEl.style.width = `${info.width * k}px`;
    this.pageEl.style.height = `${info.height * k}px`;
    this.overlay.setAttribute('viewBox', `0 0 ${info.width} ${info.height}`);
    this.drawOverlay(null);
    const key = `${this.page}|${(k * dpr).toFixed(2)}`;
    if (key === this.pendingKey) return; // the render in flight will draw it
    if (key === this.shownKey) {
      // Already on the canvas: drop any render in flight for another page or scale.
      if (this.pendingKey !== null) { this.renderToken++; this.pendingKey = null; }
      return;
    }
    const token = ++this.renderToken;
    this.pendingKey = key;
    const page = this.page;
    const t0 = performance.now();
    let r: Awaited<ReturnType<Engines['mupdf']['render']>>;
    try {
      r = await this.workers.engines.mupdf.render('working', page, k * dpr);
    } catch (e) {
      if (token === this.renderToken) this.pendingKey = null;
      throw e;
    }
    log('render', { page, scale: +(k * dpr).toFixed(2), px: r.width * r.height, ms: Math.round(performance.now() - t0), stale: token !== this.renderToken });
    if (token !== this.renderToken) return;
    this.pendingKey = null;
    this.shownKey = key;
    this.renderCanvas.width = r.width;
    this.renderCanvas.height = r.height;
    this.renderCanvas.getContext('2d')!.putImageData(new ImageData(r.rgba as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
    void this.pageChars(page); // ready before the first drag on this page
  }

  private drawOverlay(drag: Drag | null): void {
    clear(this.overlay);
    if (!this.doc) return;
    this.pageEl.classList.toggle('applying', this.phase === 'applying');
    // A result shows its marks redacted (black), as they are in its output; a failed one too,
    // so the user sees what they would accept (owner, 2026-12-19). No output: marks stay coral.
    this.pageEl.classList.toggle('done', (this.phase === 'passed' || this.phase === 'failed') && !!this.result?.output.length);
    const pts = (q: PdfQuad) => `${q[0]},${q[1]} ${q[2]},${q[3]} ${q[6]},${q[7]} ${q[4]},${q[5]}`;
    const k = this.cssScale();
    for (const m of this.marks.filter((x) => x.page === this.page)) {
      const g = s('g', { class: `mk${m.id === this.selected ? ' selected' : ''}`, 'data-mark': m.id });
      for (const q of this.markPageQuads(m)) {
        if (m.kind === 'text') {
          g.append(s('polygon', { class: 'mk-text', points: pts(q) }));
          g.append(s('line', { class: 'mk-under', x1: q[4], y1: q[5], x2: q[6], y2: q[7], 'stroke-width': 2 / k }));
        } else {
          g.append(s('polygon', { class: 'mk-area', points: pts(q), 'stroke-width': 1.5 / k, 'stroke-dasharray': `${5 / k} ${4 / k}` }));
        }
      }
      this.overlay.append(g);
    }
    if (drag?.kind === 'text' && drag.chars && drag.anchor >= 0) {
      const [a, b] = [Math.min(drag.anchor, drag.current), Math.max(drag.anchor, drag.current)];
      const preview = this.markFromChars(drag.page, drag.chars.slice(a, b + 1));
      const t = this.doc.pages[drag.page].transform;
      for (const q of preview?.quads ?? []) this.overlay.append(s('polygon', { class: 'sel-preview', points: pts(transformQuad(t, q)) }));
    } else if (drag?.kind === 'box') {
      const r = normRect(drag);
      this.overlay.append(s('rect', { class: 'box-preview', x: r.x0, y: r.y0, width: r.x1 - r.x0, height: r.y1 - r.y0, 'stroke-width': 1.5 / k, 'stroke-dasharray': `${5 / k} ${4 / k}` }));
    }
    if (this.highlight && this.highlight.page === this.page) {
      const r = this.highlight.rect;
      this.overlay.append(s('rect', { class: 'fail-outline', x: r.x0 - 3 / k, y: r.y0 - 3 / k, width: r.x1 - r.x0 + 6 / k, height: r.y1 - r.y0 + 6 / k, 'stroke-width': 2 / k, rx: 2 / k }));
    }
  }

  private renderPanel(): void {
    clear(this.panel);
    if (this.doc) this.drawOverlay(null);
    if (this.phase === 'passed' || this.phase === 'failed') return this.renderReport();

    const count = this.marks.length;
    this.panel.append(h('div', { class: 'panel-head' }, h('h2', {}, 'Marks'), h('span', { class: 'count num' }, count)));
    const scroll = h('div', { class: 'panel-scroll' });
    const tooBig = this.doc ? sizeNotice(this.doc.working.length) : null;
    if (tooBig) scroll.append(h('p', { class: 'notice', role: 'note' }, icon('alert', 14), tooBig));
    if (this.doc?.info.signed) scroll.append(h('p', { class: 'notice', role: 'note' }, icon('alert', 14), 'Signed PDF: redacting removes the signatures.'));
    if (this.doc?.info.encrypted) scroll.append(h('p', { class: 'notice', role: 'note' }, icon('lock', 14), 'The redacted copy is saved without a password.'));
    if (this.doc && this.doc.info.hiddenContentRemoved > 0) scroll.append(h('p', { class: 'notice', role: 'note' }, icon('alert', 14), `Hidden layers removed (${this.doc.info.hiddenContentRemoved}).`));
    const outside = this.doc?.info.outsidePages ?? 0;
    if (outside > 0) scroll.append(h('p', { class: 'notice', role: 'note' }, icon('alert', 14), `Content outside the visible area on ${outside} page${outside > 1 ? 's' : ''} stays in the file. Maximum mode removes it.`));
    if (!count) scroll.append(h('p', { class: 'empty-list' }, this.doc ? (this.tool === 'text' ? 'Drag across words, draw a box, or Find & mark all.' : 'Drag a box over anything to remove it.') : 'Open a PDF to start.'));
    scroll.append(this.marksList());
    this.panel.append(scroll);

    const foot = h('div', { class: 'panel-foot' });
    if (this.phase === 'applying') {
      const ul = h('ul', { class: 'steps', 'aria-live': 'polite' });
      for (const [sid, st] of this.steps) {
        ul.append(h('li', { class: `step ${st}` },
          h('span', { class: 'st' }, st === 'active' ? h('span', { class: 'spinner', 'aria-hidden': 'true' }) : st === 'done' ? icon('check', 14) : st === 'failed' ? icon('x', 14) : h('span', { class: 'pending-dot' })),
          STEP_LABELS[sid],
        ));
      }
      foot.append(ul);
    } else {
      foot.append(...this.modeControls());
      foot.append(h('button', { type: 'button', class: 'primary', disabled: !this.editable || !count, onclick: () => void this.apply() }, 'Redact & verify'));
      foot.append(h('div', { class: 'foot-note' }, 'Original stays untouched'));
    }
    this.panel.append(foot);
  }

  /**
   * The marks, each with its remove button and "also appears unmarked" link. With
   * `coverage` (a passed result), each row also says which engines verified it (§7.1).
   */
  private marksList(coverage?: Record<string, EngineId[]>): HTMLElement {
    const list = h('ul', { class: 'marks' });
    for (const m of this.marks) {
      const sel = m.id === this.selected;
      const dup = m.kind === 'text' ? this.duplicates[m.id] ?? 0 : 0;
      const engines = coverage?.[m.id];
      list.append(h('li', { class: `mark-row${sel ? ' selected' : ''}` },
        h('div', { class: 'mark-head' },
          h('button', { type: 'button', class: 'mark-main', 'aria-current': sel ? 'true' : undefined, onclick: () => this.selectMark(m.id) },
            h('span', { class: `dot${m.kind === 'area' ? ' area' : ''}`, 'aria-hidden': 'true' }),
            h('span', { class: `mark-text${m.kind === 'area' ? ' area' : ''}` }, this.markLabel(m)),
            h('span', { class: 'mark-page' }, `p${m.page + 1}`),
          ),
          this.editable ? h('button', { type: 'button', class: 'icon-btn mark-remove', 'aria-label': `Remove mark: ${this.markLabel(m)}, page ${m.page + 1}`, title: 'Remove mark', onclick: () => this.removeMark(m.id) }, icon('x', 14)) : null,
        ),
        engines ? h('div', { class: 'dup' }, engines.length ? `Verified by ${engines.map((e) => ENGINE_NAMES[e]).join(', ')}` : 'Pixel check only') : null,
        dup > 0 && this.editable ? h('div', { class: 'dup' }, `Also appears ${dup} time${dup > 1 ? 's' : ''} unmarked: `, h('button', { type: 'button', class: 'link', onclick: () => void this.markAllLike(m) }, 'Mark all?')) : null,
      ));
    }
    return list;
  }

  /** The Maximum protection switch, and the resolution choice when it is on. */
  private modeControls(): HTMLElement[] {
    const sw = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(this.maximum), 'aria-label': 'Maximum protection', disabled: !this.editable, onclick: () => this.changeSetting(() => { this.maximum = !this.maximum; }) });
    const out: HTMLElement[] = [h('div', { class: 'switch-row', title: MAX_TRADEOFFS, onclick: (e: Event) => { if (e.target !== sw && this.editable) sw.click(); } },
      h('span', {}, 'Maximum protection: pages become images', h('span', { class: 'helper' }, this.maximum ? `Text won't be selectable or searchable. Larger file. ${this.dpi} DPI.` : "Text won't be selectable or searchable. Larger file.")),
      sw,
    )];
    if (this.maximum) {
      const opt = (d: 200 | 300, label: string) => h('button', { type: 'button', 'aria-pressed': String(this.dpi === d), onclick: () => this.changeSetting(() => { this.dpi = d; }) }, label);
      out.push(h('div', { class: 'dpi', role: 'group', 'aria-label': 'Image resolution' }, opt(200, '200 DPI'), opt(300, '300 DPI')));
    }
    return out;
  }

  /**
   * The marks a failed result can leave out ("Redact the rest"): only when every failure names
   * its mark (checks A and B), and at least one mark would remain. Otherwise null.
   */
  private leavableMarks(gate: GateResult): Mark[] | null {
    const failed = gate.checks.filter((c) => !c.passed).flatMap((c) => c.details);
    if (!failed.length || failed.some((d) => !d.markId)) return null;
    const ids = new Set(failed.map((d) => d.markId!));
    const out = this.marks.filter((m) => ids.has(m.id));
    if (out.length !== ids.size || out.length === this.marks.length) return null;
    return out;
  }

  /** The user confirmed: drop these marks and redact and verify the rest, as a new run. */
  private redactTheRest(out: Mark[]): void {
    const ids = new Set(out.map((m) => m.id));
    const labels = out.map((m) => `${this.markLabel(m)}, page ${m.page + 1}`);
    log('left-out', { marks: out.length, remaining: this.marks.length - out.length });
    this.leaveResult('left-out');
    this.marks = this.marks.filter((m) => !ids.has(m.id));
    if (this.selected && ids.has(this.selected)) this.selected = null;
    this.leftOut = labels;
    void this.refreshDuplicates();
    void this.apply();
  }

  private renderReport(): void {
    const r = this.result!;
    const passed = this.phase === 'passed';
    this.panel.append(h('div', { class: 'panel-head' },
      h('h2', { class: passed ? 'ok' : 'bad' }, passed ? icon('check', 15) : icon('x', 15), passed ? 'Verified' : this.accepted ? 'Accepted · not verified' : 'Not saved'),
    ));
    const scroll = h('div', { class: 'panel-scroll' });
    if (this.leftOut.length) {
      scroll.append(h('div', { class: 'notice warn', role: 'note' }, icon('alert', 14),
        h('span', {}, 'Left unredacted: ', h('strong', {}, this.leftOut.join('; ')))));
    }
    if (!passed && this.accepted) {
      scroll.append(h('div', { class: 'notice warn', role: 'note' }, icon('alert', 14),
        h('span', {}, 'Redaction accepted without passing every check')));
    }
    const leavable = passed ? null : this.leavableMarks(r.gate);
    if (leavable && this.confirmLeaveOut) {
      scroll.append(h('div', { class: 'notice warn confirm-leave', role: 'alertdialog', 'aria-label': 'Leave marks unredacted' }, icon('alert', 14),
        h('span', {},
          `Leave unverified ${leavable.length === 1 ? 'mark' : 'marks'} unredacted: `,
          h('strong', {}, leavable.map((m) => `${this.markLabel(m)}, page ${m.page + 1}`).join('; ')),
          '. The rest is redacted again.')));
    }
    if (passed) {
      const ul = h('ul', { class: 'checks' });
      for (const c of r.gate.checks) ul.append(h('li', { class: 'check ok' }, h('span', { class: 'ci' }, icon('check', 15)), h('span', {}, c.summary)));
      scroll.append(ul);
      scroll.append(h('div', { class: 'out-file' },
        h('strong', {}, r.name),
        r.gate.mode === 'maximum' ? h('span', {}, 'Maximum mode: pages saved as images') : null,
        h('span', { class: 'num' }, formatBytes(r.output.length)),
      ));
    } else {
      if (r.gate.overridable) {
        scroll.append(h('p', { class: 'notice', role: 'note' }, icon('alert', 14),
          'Marked content verified gone. Only small changes elsewhere: click one to see it.'));
      }
      for (const c of r.gate.checks.filter((x) => !x.passed)) {
        for (const d of c.details) {
          const meta = [`Check ${c.id} · ${c.name}`, d.page !== undefined ? `page ${d.page + 1}` : '', d.engine ? ENGINE_NAMES[d.engine] : ''].filter(Boolean).join(' · ');
          scroll.append(h('button', { type: 'button', class: 'failure', onclick: () => this.showFailure(d.page, d.region) },
            h('span', { class: 'ci' }, icon('x', 15)),
            h('span', {}, d.message, h('span', { class: 'meta' }, meta)),
          ));
        }
      }
      const ok = r.gate.checks.filter((x) => x.passed);
      if (ok.length) {
        const ul = h('ul', { class: 'checks' });
        for (const c of ok) ul.append(h('li', { class: 'check ok' }, h('span', { class: 'ci' }, icon('check', 15)), h('span', {}, c.summary)));
        scroll.append(ul);
      }
    }
    // The marks stay listed under a result, so a mark can be removed or added from here;
    // any change discards the result and continues editing (replaces "Edit marks").
    scroll.append(h('h3', { class: 'section-label' }, `Marks · ${this.marks.length}`));
    scroll.append(this.marksList(passed && r.gate.mode === 'normal' ? r.gate.perMarkCoverage : undefined));
    this.panel.append(scroll);
    const foot = h('div', { class: 'panel-foot' });
    const saved = this.saveNotice();
    if ((passed || this.accepted) && saved) foot.append(saved);
    if (passed) foot.append(this.downloadButton(false));
    else if (this.accepted) foot.append(this.downloadButton(true));
    else if (leavable && this.confirmLeaveOut) {
      foot.append(h('button', { type: 'button', class: 'primary', onclick: () => this.redactTheRest(leavable) }, `Leave ${leavable.length === 1 ? 'it' : 'them'} unredacted, redact the rest`));
      foot.append(h('button', { type: 'button', class: 'secondary', onclick: () => { this.confirmLeaveOut = false; this.renderPanel(); } }, 'Cancel'));
    } else {
      if (leavable) foot.append(h('button', { type: 'button', class: 'secondary', onclick: () => { this.confirmLeaveOut = true; this.renderPanel(); } }, 'Redact the rest…'));
      // No output (the pipeline stopped): nothing to accept.
      if (r.output.length) foot.append(h('button', { type: 'button', class: 'secondary anyway', onclick: () => this.acceptRedaction(r.gate) }, 'Accept redaction'));
    }
    foot.append(...this.modeControls());
    foot.append(h('div', { class: 'foot-note' }, passed || this.accepted
      ? 'Changing a mark or the mode discards this result.'
      : r.gate.overridable
        ? 'Accept, or adjust and Redact & verify again.'
        : 'Accept, or adjust and Redact & verify again.'));
    this.panel.append(foot);
  }

  private showFailure(page: number | undefined, region: PdfRect | undefined): void {
    if (page === undefined) return;
    this.highlight = region ? { page, rect: region } : null;
    if (page !== this.page) { this.page = page; void this.renderPage(); this.renderTop(); this.renderRail(); }
    this.drawOverlay(null);
  }

  private renderHelp(): void {
    clear(this.helpEl);
    this.helpEl.hidden = !this.showHelp;
    if (!this.showHelp) return;
    const close = h('button', { type: 'button', class: 'secondary', onclick: () => { this.showHelp = false; this.renderHelp(); } }, 'Close');
    // Terminal commands for the main account (owner, 2026-12-21: the help is just these).
    const cmd = (label: string, text: string) => {
      const code = h('code', {}, text);
      const copy = h('button', { type: 'button', class: 'icon-btn copy', 'aria-label': `Copy: ${label}`, title: 'Copy' }, icon('copy', 14));
      copy.addEventListener('click', () => {
        const done = () => { copy.replaceChildren(icon('check', 14)); window.setTimeout(() => copy.replaceChildren(icon('copy', 14)), 1500); };
        const select = () => { const r = document.createRange(); r.selectNodeContents(code); const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(r); };
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, select);
        else select();
      });
      return h('li', { class: 'cmd' }, h('span', { class: 'cmd-label' }, label), h('div', { class: 'cmd-row' }, code, copy));
    };
    this.helpEl.append(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Help' },
      h('h2', {}, 'Terminal commands'),
      h('ul', { class: 'cmds' },
        cmd('Quit Lethe', `osascript -e 'quit app "Lethe"'`),
        cmd('Install or update (quit Lethe first)', 'bash /Users/Shared/Lethe-install.sh'),
        cmd('Send the log, if Save log fails (quit Lethe first)', 'bash /Users/Shared/Lethe-send-logs.sh --clear'),
        cmd('Open the saved logs', 'open /Users/Shared/Lethe-logs'),
        cmd('Show the installed build', 'codesign -dvvv ~/Applications/Lethe.app 2>&1 | grep CDHash'),
        cmd('Uninstall (deletes the app and its logs)', 'rm -rf ~/Applications/Lethe.app ~/Library/Containers/com.lethe.app /Users/Shared/Lethe-logs'),
      ),
      h('p', { class: 'version' }, `Version ${__LETHE_VERSION__}`),
      close,
    ));
    queueMicrotask(() => close.focus());
  }
}
