import { describe, expect, it } from 'vitest';
import { deliveryWindow, formatDeliveryWindow, parseLocation, transitDays } from '@threadkart/shared';

// Wednesday 18 Nov 2026, 10 am
const WED = new Date(2026, 10, 18, 10, 0);

describe('delivery estimates', () => {
  it('reads seller locations', () => {
    expect(parseLocation('Mysuru, Karnataka')).toEqual({ city: 'Mysuru', state: 'Karnataka' });
  });
  it('is faster nearby than across the country', () => {
    expect(transitDays({ city: 'Surat', state: 'Gujarat' }, { city: 'Surat', state: 'Gujarat' })).toEqual([1, 2]);
    expect(transitDays({ state: 'Gujarat' }, { state: 'Gujarat' })).toEqual([2, 3]);
    expect(transitDays({ state: 'Gujarat' }, { state: 'Maharashtra' })).toEqual([2, 4]);
    expect(transitDays({ state: 'Gujarat' }, { state: 'Karnataka' })).toEqual([3, 5]);
    expect(transitDays({ state: 'Tamil Nadu' }, { state: 'Assam' })).toEqual([5, 8]);
    expect(transitDays({ state: 'Nowhere' }, { state: 'Delhi' })).toEqual([3, 6]);
    // "Area, City" seller locations are understood
    expect(transitDays(parseLocation('Bandra, Mumbai'), { city: 'Surat', state: 'Gujarat' })).toEqual([2, 4]);
    expect(transitDays(parseLocation('Bandra, Mumbai'), { city: 'Mumbai', state: 'Maharashtra' })).toEqual([1, 2]);
    expect(transitDays(parseLocation('Bandra, Mumbai'), { city: 'Pune', state: 'Maharashtra' })).toEqual([2, 3]);
  });
  it('adds packing days and never promises a Sunday', () => {
    const w = deliveryWindow({ city: 'Jaipur', state: 'Rajasthan' }, { city: 'New Delhi', state: 'Delhi' }, WED);
    // packing Thu (1) / Fri (2), transit 2–4 days → Sat 21 to Tue 24 (Sunday skipped)
    expect(w).toMatchObject({ earliest: '2026-11-21', latest: '2026-11-24', minDays: 3, maxDays: 6 });
    for (const d of [w.earliest, w.latest]) expect(new Date(`${d}T12:00:00`).getDay()).not.toBe(0);
  });
  it('counts late-evening orders from the next day', () => {
    const late = deliveryWindow({ state: 'Gujarat' }, { state: 'Gujarat' }, new Date(2026, 10, 18, 20, 0));
    const early = deliveryWindow({ state: 'Gujarat' }, { state: 'Gujarat' }, WED);
    expect(late.earliest >= early.earliest).toBe(true);
  });
  it('formats a window for customers', () => {
    expect(formatDeliveryWindow('2026-11-21', '2026-11-24')).toBe('Sat, 21 – Tue, 24 Nov');
    expect(formatDeliveryWindow('2026-11-28', '2026-12-02')).toBe('Sat, 28 Nov – Wed, 2 Dec');
    expect(formatDeliveryWindow('2026-11-24', '2026-11-24')).toBe('Tue, 24 Nov');
  });
});
