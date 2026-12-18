// The async shape of an engine as seen from outside its worker (or from a Node test).

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic method mapping
type AnyFn = (...args: any[]) => any;

export type Remote<T> = {
  [K in keyof T as T[K] extends AnyFn ? K : never]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
};

/** Wrap a local object (Node tests) so it has the same async shape as a worker proxy. */
export function local<T extends object>(obj: T): Remote<T> {
  return new Proxy(obj, {
    get(target, prop) {
      const v = (target as Record<string | symbol, unknown>)[prop];
      if (typeof v !== 'function') return v;
      // Byte arrays are copied, as a worker call would (structured clone): the engine never
      // shares the caller's buffer (SPEC_C C5.1, §7.1).
      return async (...args: unknown[]) => (v as AnyFn).apply(target, args.map((a) => (a instanceof Uint8Array ? a.slice() : a)));
    },
  }) as unknown as Remote<T>;
}
