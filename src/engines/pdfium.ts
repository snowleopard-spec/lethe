// PDFium (WebAssembly, @hyzyla/pdfium) as verification engine 3: text, and rendering for B1.

import type { PDFiumLibrary } from '@hyzyla/pdfium';
import type { GateDetail } from '../model/types';
import type { MarkRegion } from '../model/regions';
import { countNotBlack } from '../gate/pixels';
import { quadBBox } from '../model/geometry';

export class PdfiumEngine {
  private docs = new Map<string, Uint8Array>();
  constructor(private lib: PDFiumLibrary) {}

  load(key: string, bytes: Uint8Array): void { this.docs.set(key, bytes); }
  unload(key: string): void { this.docs.delete(key); }
  clear(): void { this.docs.clear(); }

  private async open(key: string) {
    const bytes = this.docs.get(key);
    if (!bytes) throw new Error(`no document "${key}"`);
    return this.lib.loadDocument(bytes.slice());
  }

  async pageTexts(key: string): Promise<string[]> {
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
        p.close();
        const raster = { width: r.width, height: r.height, n: 4, data: r.data, scale };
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
