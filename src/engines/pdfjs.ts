// pdf.js as verification engine 2: text extraction only (§7.1).
// The pdf.js module is injected so the same code runs in Node (legacy build) and in a worker.

import type * as PdfjsLib from 'pdfjs-dist';

type Lib = Pick<typeof PdfjsLib, 'getDocument'>;
export type PdfjsOptions = { cMapUrl: string; standardFontDataUrl: string; worker?: PdfjsLib.PDFWorker; useWorkerFetch?: boolean };

export class PdfjsEngine {
  private docs = new Map<string, Uint8Array>();
  /** Page texts per document key, so the gate's "before" counts don't re-extract (cleared on load). */
  private texts = new Map<string, Promise<string[]>>();
  constructor(private lib: Lib, private opts: PdfjsOptions) {}

  load(key: string, bytes: Uint8Array): void { this.docs.set(key, bytes); this.texts.delete(key); }
  unload(key: string): void { this.docs.delete(key); this.texts.delete(key); }
  clear(): void { this.docs.clear(); this.texts.clear(); }

  /** For the log: bytes of documents held, in MB (pdf.js's own memory is not visible). */
  memory(): { heldMB: number } {
    let held = 0;
    for (const b of this.docs.values()) held += b.length;
    return { heldMB: Math.round(held / 1e6) };
  }

  pageTexts(key: string): Promise<string[]> {
    let t = this.texts.get(key);
    if (!t) {
      t = this.extractTexts(key);
      t.catch(() => this.texts.delete(key));
      this.texts.set(key, t);
    }
    return t;
  }

  private async extractTexts(key: string): Promise<string[]> {
    const bytes = this.docs.get(key);
    if (!bytes) throw new Error(`no document "${key}"`);
    // pdf.js takes the bytes over (it transfers them to its own worker): hand over this
    // engine's copy rather than make another. The texts stay cached under the key.
    this.docs.delete(key);
    const task = this.lib.getDocument({
      data: bytes,
      cMapUrl: this.opts.cMapUrl,
      cMapPacked: true,
      standardFontDataUrl: this.opts.standardFontDataUrl,
      worker: this.opts.worker,
      ...(this.opts.useWorkerFetch !== undefined ? { useWorkerFetch: this.opts.useWorkerFetch } : {}),
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
    });
    const pdf = await task.promise;
    try {
      const out: string[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const tc = await page.getTextContent();
        let s = '';
        for (const it of tc.items) {
          if (!('str' in it)) continue;
          s += it.str;
          if (it.hasEOL) s += '\n';
        }
        out.push(s);
        page.cleanup();
      }
      return out;
    } finally {
      await task.destroy();
    }
  }
}
