import { describe, it, expect } from 'vitest';
import { normalise, normaliseMapped, countInTexts } from '../../src/model/normalise';

describe('normalise (§7.2)', () => {
  it('folds ligatures and full-width forms (NFKC)', () => {
    expect(normalise('ﬁnance ﬂow')).toBe('finance flow');
    expect(normalise('ＳＥＣＲＥＴ－７')).toBe('secret-7');
  });
  it('removes soft hyphens and zero-width characters', () => {
    expect(normalise('SE­CR​ET‌-‍7⁠Q﻿4X')).toBe('secret-7q4x');
  });
  it('lower-cases and collapses whitespace, trims', () => {
    expect(normalise('  Daniel\t R.\n\n Whitcombe   ')).toBe('daniel r. whitcombe');
  });
  it('equals whole-string NFKC on composed and decomposed accents', () => {
    for (const s of ['Résumé', 'Résumé', 'ﬁancé', 'Ǆemal', '①②', 'Straße', 'ÅNGSTRÖM']) {
      const ref = s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
      expect(normalise(s)).toBe(ref);
    }
  });
  it('maps every output character back to its source', () => {
    const m = normaliseMapped('a ﬁ b');
    expect(m.text).toBe('a fi b');
    expect(m.map).toEqual([0, 1, 2, 2, 3, 4]);
  });
});

describe('occurrence counting', () => {
  it('matches across engine spacing differences (space-stripped variant)', () => {
    expect(countInTexts(['SECRET - 7Q4X'], 'secret-7q4x')).toBe(1);
    expect(countInTexts(['S E C R E T-7Q4X'], 'secret-7q4x')).toBe(1);
  });
  it('joins hyphenation across line ends', () => {
    expect(countInTexts(['Whit-\ncombe'], 'whitcombe')).toBe(1);
  });
  it('counts non-overlapping matches over all pages', () => {
    expect(countInTexts(['aaa SECRET x SECRET', 'secret'], 'secret')).toBe(3);
  });
});
