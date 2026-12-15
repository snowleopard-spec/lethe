// §5.1: a mark drawn on screen lands on the same content in PDF space, for rotated, cropped and zoomed pages.
import { describe, it, expect } from 'vitest';
import { MupdfEngine } from '../../src/engines/mupdf/engine';
import { fixture } from '../integration/harness';
import { screenRectToUser, userRectToScreen } from '../../src/model/coords';
import { quadBBox } from '../../src/model/geometry';

function setup(file: string) {
  const e = new MupdfEngine();
  e.load('working', fixture(file));
  return e;
}

describe('coordinate mapping', () => {
  for (const [page, rot] of [[0, 90], [1, 180], [2, 270]] as const) {
    it(`rotated ${rot}: screen box around a word maps to the word's user-space position`, () => {
      const e = setup('06-rotated.pdf');
      const info = e.pageInfos('working')[page];
      const word = e.words('working', page).find((w) => w.text === 'Rotated')!;
      for (const zoom of [0.5, 1, 1.7, 3]) {
        const b = quadBBox(word.quad);
        const screen = { x0: b.x0 * zoom, y0: b.y0 * zoom, x1: b.x1 * zoom, y1: b.y1 * zoom };
        const user = screenRectToUser(info, zoom, screen);
        // "Rotated" is drawn at user (72, 660), 12 pt Helvetica.
        expect(user.x0).toBeCloseTo(72, 0);
        expect(user.y0).toBeLessThan(660);
        expect(user.y1).toBeGreaterThan(668);
        const back = userRectToScreen(info, zoom, user);
        expect(back.x0).toBeCloseTo(screen.x0, 6);
        expect(back.y1).toBeCloseTo(screen.y1, 6);
      }
      // Page space is the rotated, visible page.
      expect([info.width, info.height]).toEqual(rot === 180 ? [612, 792] : [792, 612]);
    });
  }

  it('cropped: page space starts at the CropBox corner', () => {
    const e = setup('07-cropped.pdf');
    const info = e.pageInfos('working')[0];
    expect([info.width, info.height]).toEqual([450, 460]);
    const word = e.words('working', 0).find((w) => w.text === 'holder:')!;
    const user = screenRectToUser(info, 2, (() => { const b = quadBBox(word.quad); return { x0: b.x0 * 2, y0: b.y0 * 2, x1: b.x1 * 2, y1: b.y1 * 2 }; })());
    expect(user.y0).toBeLessThan(660);
    expect(user.y1).toBeGreaterThan(668);
    expect(user.x0).toBeGreaterThan(100); // "Account holder:" starts at 72; "holder:" after it
  });
});
