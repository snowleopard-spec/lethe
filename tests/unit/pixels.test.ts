import { describe, it, expect } from 'vitest';
import { bigDiffRegions, type Raster } from '../../src/gate/pixels';

/** A white 60×40 grey raster with dark vertical bars at the given x positions (2 px wide, 20 tall). */
function raster(bars: number[]): Raster {
  const w = 60, h = 40, data = new Uint8Array(w * h).fill(255);
  for (const x0 of bars) for (let y = 10; y < 30; y++) for (let x = x0; x < x0 + 2; x++) data[y * w + x] = 0;
  return { width: w, height: h, n: 1, data, scale: 2 };
}

describe('bigDiffRegions shift tolerance (check E2)', () => {
  it('flags a bar moved by 2 px without tolerance', () => {
    expect(bigDiffRegions(raster([20]), raster([22]), null).length).toBeGreaterThan(0);
  });
  it('accepts a bar moved by 2 px with a 3 px tolerance', () => {
    expect(bigDiffRegions(raster([20]), raster([22]), null, 32, 4, 3)).toEqual([]);
  });
  it('still flags a bar moved further than the tolerance', () => {
    expect(bigDiffRegions(raster([20]), raster([30]), null, 32, 4, 3).length).toBeGreaterThan(0);
  });
  it('still flags a removed bar and an added bar', () => {
    expect(bigDiffRegions(raster([20, 40]), raster([20]), null, 32, 4, 3).length).toBeGreaterThan(0);
    expect(bigDiffRegions(raster([20]), raster([20, 40]), null, 32, 4, 3).length).toBeGreaterThan(0);
  });
});
