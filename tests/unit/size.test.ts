import { describe, it, expect } from 'vitest';
import { sizeNotice } from '../../src/ui/size';

describe('sizeNotice', () => {
  it('says nothing for files that redact fine (the owner\'s 184 MB file)', () => {
    expect(sizeNotice(184_498_189)).toBeNull();
    expect(sizeNotice(200e6)).toBeNull();
  });
  it('warns near the limit', () => {
    expect(sizeNotice(230e6)).toMatch(/230 MB, close to the 250 MB limit/);
  });
  it('says likely too large above the limit', () => {
    expect(sizeNotice(386e6)).toMatch(/386 MB, likely too large.*Split it first/);
  });
});
