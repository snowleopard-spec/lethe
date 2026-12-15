// Screen <-> page <-> PDF user space (§5.1). The UI draws a page at `zoom` CSS px per point,
// so screen = page space × zoom (relative to the page's top-left corner).

import type { PageInfo, PdfQuad, PdfRect } from './types';
import { invert, normRect, quadBBox, rectToQuad, transformQuad, scale } from './geometry';

export function screenRectToUser(info: PageInfo, zoom: number, r: PdfRect): PdfRect {
  const page = transformQuad(scale(1 / zoom), rectToQuad(normRect(r)));
  return quadBBox(transformQuad(invert(info.transform), page));
}

export function userQuadToScreen(info: PageInfo, zoom: number, q: PdfQuad): PdfQuad {
  return transformQuad(scale(zoom), transformQuad(info.transform, q));
}

export function userRectToScreen(info: PageInfo, zoom: number, r: PdfRect): PdfRect {
  return quadBBox(userQuadToScreen(info, zoom, rectToQuad(r)));
}

export function pageQuadToUser(info: PageInfo, q: PdfQuad): PdfQuad {
  return transformQuad(invert(info.transform), q);
}
