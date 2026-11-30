import { describe, expect, it } from 'vitest';
import { TtlCache } from '../src/lib/ttlCache.js';

describe('TtlCache (catalogue totals and facets)', () => {
  it('reuses a value until it expires, then recomputes', async () => {
    let t = 0;
    let calls = 0;
    const cache = new TtlCache<number>(1000, 10, () => t);
    const compute = async () => ++calls;
    expect(await cache.get('k', compute)).toBe(1);
    t = 999;
    expect(await cache.get('k', compute)).toBe(1);
    t = 1000;
    expect(await cache.get('k', compute)).toBe(2);
  });

  it('shares one computation between concurrent callers', async () => {
    let calls = 0;
    const cache = new TtlCache<number>(1000);
    const slow = () => new Promise<number>((r) => setTimeout(() => r(++calls), 10));
    const values = await Promise.all([cache.get('k', slow), cache.get('k', slow), cache.get('k', slow)]);
    expect(values).toEqual([1, 1, 1]);
    expect(calls).toBe(1);
  });

  it('does not cache failures', async () => {
    const cache = new TtlCache<number>(1000);
    await expect(cache.get('k', () => Promise.reject(new Error('db down')))).rejects.toThrow('db down');
    expect(await cache.get('k', async () => 7)).toBe(7);
  });

  it('caps its size by evicting the oldest entries', async () => {
    const cache = new TtlCache<number>(1000, 2);
    for (const k of ['a', 'b', 'c']) await cache.get(k, async () => 1);
    expect(cache.size).toBe(2);
    let recomputed = false;
    await cache.get('a', async () => ((recomputed = true), 1));
    expect(recomputed).toBe(true);
  });

  it('is a pass-through when disabled', async () => {
    let calls = 0;
    const cache = new TtlCache<number>(0);
    await cache.get('k', async () => ++calls);
    await cache.get('k', async () => ++calls);
    expect(calls).toBe(2);
  });
});
