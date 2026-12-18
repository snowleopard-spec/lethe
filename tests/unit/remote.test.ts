// SPEC_C C5.1: the Node wrapper copies byte arrays, as a worker call does, so an engine never
// shares the caller's buffer (§7.1) once the pipeline stopped copying before each call.
import { describe, it, expect } from 'vitest';
import { local } from '../../src/workers/remote';

describe('local()', () => {
  it('hands the engine a copy of every Uint8Array argument', async () => {
    let seen: Uint8Array | null = null;
    let other: unknown = null;
    const engine = { load(_k: string, b: Uint8Array, o: { x: number }) { seen = b; other = o; } };
    const bytes = new Uint8Array([1, 2, 3]);
    const opts = { x: 1 };
    await local(engine).load('k', bytes, opts);
    expect(seen).not.toBe(bytes);
    expect(seen!.buffer).not.toBe(bytes.buffer);
    expect([...seen!]).toEqual([1, 2, 3]);
    bytes[0] = 9;
    expect(seen![0]).toBe(1);
    expect(other).toBe(opts); // other arguments are passed as they are
  });
});
