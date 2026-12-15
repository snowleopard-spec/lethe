import { describe, it, expect } from 'vitest';
import { openSession, marksFrom, run, secretCounts, failures } from './harness';
import { SECRET } from '../fixtures-src/constants.mjs';

describe('smoke', () => {
  it('fixture 1 normal', async () => {
    const s = await openSession('01-plain.pdf');
    const marks = await marksFrom(s, [{ find: SECRET }]);
    const r = await run(s, marks);
    console.log(JSON.stringify(r.searchList), failures(r.gate));
    expect(r.gate.passed).toBe(true);
    console.log(await secretCounts(s, r.output, SECRET));
  });
});
