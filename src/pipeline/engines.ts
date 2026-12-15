import type { Remote } from '../workers/remote';
import type { MupdfEngine } from '../engines/mupdf/engine';
import type { PdfjsEngine } from '../engines/pdfjs';
import type { PdfiumEngine } from '../engines/pdfium';

/** The three engines, each isolated (own worker in the app; own instance in tests). */
export type Engines = {
  mupdf: Remote<MupdfEngine>;
  pdfjs: Remote<PdfjsEngine>;
  pdfium: Remote<PdfiumEngine>;
};
