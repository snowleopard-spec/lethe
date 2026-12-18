// PDFium (WebAssembly, @hyzyla/pdfium) as verification engine 3: text, and rendering for B1.

import type { PDFiumLibrary } from '@hyzyla/pdfium';
import type { GateDetail } from '../model/types';
import type { MarkRegion } from '../model/regions';
import { countNotBlack } from '../gate/pixels';
import { quadBBox } from '../model/geometry';

export class PdfiumEngine {
  private docs = new Map<string, Uint8Array>();
  /** Page texts per document key, so the gate's "before" counts don't re-extract (cleared on load). */
  private texts = new Map<string, Promise<string[]>>();
  constructor(private lib: PDFiumLibrary) {}

  load(key: string, bytes: Uint8Array): void { this.docs.set(key, bytes); this.texts.delete(key); }
  unload(key: string): void { this.docs.delete(key); this.texts.delete(key); }
  clear(): void { this.docs.clear(); this.texts.clear(); }

  /** For the log: heap size and bytes of documents held, in MB (-1 = unknown). */
  memory(): { heapMB: number; heldMB: number } {
    let held = 0;
    for (const b of this.docs.values()) held += b.length;
    // The binding keeps its Emscripten module private; its heap view is read for the log only.
    const heap = (this.lib as unknown as { module?: { HEAPU8?: Uint8Array } }).module?.HEAPU8?.length;
    return { heapMB: heap === undefined ? -1 : Math.round(heap / 1e6), heldMB: Math.round(held / 1e6) };
  }

  private async open(key: string) {
    const bytes = this.docs.get(key);
    if (!bytes) throw new Error(`no document "${key}"`);
    return this.lib.loadDocument(bytes); // the binding copies the bytes into its own heap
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
    const d = await this.open(key);
    try {
      const out: string[] = [];
      for (const p of d.pages()) { out.push(p.getText()); p.close(); }
      return out;
    } finally {
      d.destroy();
    }
  }

  /** B1 with PDFium rendering (§7.3): near-black under every mark. */
  async checkB1(key: string, regions: MarkRegion[], scale = 2): Promise<GateDetail[]> {
    const d = await this.open(key);
    const out: GateDetail[] = [];
    try {
      const pages = [...new Set(regions.map((r) => r.page))];
      for (const page of pages) {
        const p = d.getPage(page);
        const r = await p.render({ scale, render: 'bitmap', colorSpace: 'RGBA' });
        // The binding floors the page size in points before scaling (595.28 → 595), so the
        // bitmap is a little smaller than page × scale: measure the real scale per axis
        // (owner's log 2026-12-17: one edge pixel row/column failed on A4 pages).
        const { originalWidth: ow, originalHeight: oh } = p.getOriginalSize();
        p.close();
        const swapped = Math.abs(r.width / ow - r.height / oh) > Math.abs(r.width / oh - r.height / ow);
        const [pw, ph] = swapped ? [oh, ow] : [ow, oh];
        const raster = { width: r.width, height: r.height, n: 4, data: r.data, scale, sx: r.width / pw, sy: r.height / ph };
        for (const reg of regions.filter((x) => x.page === page)) {
          for (const q of reg.box) {
            const { bad, total } = countNotBlack(raster, q);
            if (bad > 0) out.push({ page, markId: reg.markId, engine: 'pdfium', region: quadBBox(q), message: `page ${page + 1}: ${bad} of ${total} pixels under the mark are not black (PDFium render)` });
          }
        }
      }
    } finally {
      d.destroy();
    }
    return out;
  }
}
