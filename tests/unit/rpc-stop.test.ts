// A stopped worker's waiting calls fail at once, so nothing keeps it referenced (rpc.ts stop).
import { describe, expect, test } from 'vitest';
import { connect, stop } from '../../src/workers/rpc';

class FakeWorker {
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  sent: unknown[] = [];
  terminated = false;
  postMessage(m: unknown) { this.sent.push(m); }
  terminate() { this.terminated = true; }
  reply(data: unknown) { this.onmessage?.({ data } as MessageEvent); }
}

async function ready() {
  const w = new FakeWorker();
  const p = connect<{ work(n: number): number }>(w as unknown as Worker);
  w.reply('__lethe_ready__');
  return { w, engine: await p };
}

describe('stop', () => {
  test('a call answered before stop resolves normally', async () => {
    const { w, engine } = await ready();
    const r = engine.work(1);
    w.reply({ id: 1, ok: true, value: 42 });
    await expect(r).resolves.toBe(42);
  });

  test('calls still waiting fail at once, the worker is terminated and detached', async () => {
    const { w, engine } = await ready();
    const a = engine.work(1), b = engine.work(2);
    stop(w as unknown as Worker);
    await expect(a).rejects.toThrow('engine restarted');
    await expect(b).rejects.toThrow('engine restarted');
    expect(w.terminated).toBe(true);
    expect(w.onmessage).toBeNull();
    expect(w.onerror).toBeNull();
  });

  test('a call made after stop fails without posting', async () => {
    const { w, engine } = await ready();
    stop(w as unknown as Worker);
    const before = w.sent.length;
    await expect(engine.work(3)).rejects.toThrow('engine restarted');
    expect(w.sent.length).toBe(before);
  });
});
