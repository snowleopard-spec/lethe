// Core data model (SPEC §5, §7.7).
//
// Two coordinate systems appear in the code:
// - PDF user space (points, y up, before page rotation/crop): how marks are STORED (§5.1).
// - Page space (MuPDF "fitz" space: the visible page, origin top-left, y down, rotation and
//   CropBox applied, in points). Every geometric comparison runs here. A page's
//   `transform` maps user space to page space.

export type PageIndex = number; // 0-based
export type PdfRect = { x0: number; y0: number; x1: number; y1: number };
/** ul, ur, ll, lr corners: [ulx, uly, urx, ury, llx, lly, lrx, lry]. */
export type PdfQuad = [number, number, number, number, number, number, number, number];
/** a b c d e f */
export type Matrix = [number, number, number, number, number, number];

export type Mark =
  | { id: string; kind: 'text'; page: PageIndex; quads: PdfQuad[]; text: string }
  | { id: string; kind: 'area'; page: PageIndex; rect: PdfRect };

export type EngineId = 'mupdf' | 'pdfjs' | 'pdfium';
export const ENGINES: EngineId[] = ['mupdf', 'pdfjs', 'pdfium'];

export type SearchListEntry = {
  markId: string;
  needle: string; // normalised (§7.2)
  source: 'marked-text' | 'text-under-area';
  markedCount: number;
  before: Record<EngineId, number>;
};

export type Mode = 'normal' | 'maximum';

export type GateDetail = {
  page?: number;
  markId?: string;
  engine?: EngineId;
  message: string;
  /** Page-space region to outline in the UI when the failure is clicked. */
  region?: PdfRect;
  /** Set on check E pixel changes (E2 regions): the only failures the report calls small changes outside the marks. */
  part?: 'E2';
};

export type CheckId = 'A' | 'B' | 'C' | 'D' | 'E';

export type CheckResult = {
  id: CheckId;
  name: string;
  passed: boolean;
  /** One-line summary for the report, e.g. "Text gone · 3/3 engines". */
  summary: string;
  details: GateDetail[];
};

export type GateResult = {
  passed: boolean;
  checks: CheckResult[];
  perMarkCoverage: Record<string, EngineId[]>;
  mode: Mode;
  /**
   * Not passed, but the only failures are E2 pixel changes outside the marks: everything
   * marked is verified gone, so the user may save anyway after looking at them.
   */
  overridable?: boolean;
};

export type PageInfo = {
  /** Visible page size in points (page space). */
  width: number;
  height: number;
  /** User space -> page space. */
  transform: Matrix;
};

/** One mark region expressed in page space: a quad (text) or rect-as-quad (area). */
export type Region = { markId: string; page: number; kind: 'text' | 'area'; quads: PdfQuad[] };

export type Word = { text: string; quad: PdfQuad; line: number };

/** A character as MuPDF extracts it, in page space. */
export type Char = { c: string; quad: PdfQuad; line: number };
