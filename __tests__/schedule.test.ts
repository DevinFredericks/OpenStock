import { describe, expect, it } from 'vitest';
import { dueSlot, nextSlot, slotsFor } from '@/lib/analysis/schedule';
import { environmentsCompatible } from '@/lib/deploy/mandate.server';
import { CALENDARS } from '@/lib/market-history/calendar';

const US = CALENDARS.US;
const cfg = { preMarketMinutes: 60, intradayEveryMinutes: 120, postMarketMinutes: 30 };

describe('analysis schedule', () => {
    it('follows New York local time across daylight saving', () => {
        // winter (EST, UTC-5): 08:30 local = 13:30Z; summer (EDT, UTC-4): 08:30 local = 12:30Z
        expect(slotsFor(US, '2026-03-06', cfg)[0].at.toISOString()).toBe('2026-03-06T13:30:00.000Z');
        expect(slotsFor(US, '2026-03-09', cfg)[0].at.toISOString()).toBe('2026-03-09T12:30:00.000Z');
        expect(slotsFor(US, '2026-11-02', cfg)[0].at.toISOString()).toBe('2026-11-02T13:30:00.000Z');
    });

    it('lists pre-market, intraday and post-market slots; none on holidays and weekends', () => {
        const s = slotsFor(US, '2026-12-10', cfg);
        expect(s.map((x) => x.id)).toEqual(['US:2026-12-10:pre_market:08:30', 'US:2026-12-10:intraday:11:30', 'US:2026-12-10:intraday:13:30', 'US:2026-12-10:intraday:15:30', 'US:2026-12-10:post_market:16:30']);
        expect(slotsFor(US, '2026-12-25', cfg)).toEqual([]); // Christmas
        expect(slotsFor(US, '2026-12-12', cfg)).toEqual([]); // Saturday
        expect(slotsFor(CALENDARS.CRYPTO, '2026-12-10', cfg)).toEqual([]); // no sessions to schedule around
    });

    it('respects early closes (day after Thanksgiving closes 13:00)', () => {
        const s = slotsFor(US, '2026-11-27', cfg);
        expect(s.map((x) => x.id)).toEqual(['US:2026-11-27:pre_market:08:30', 'US:2026-11-27:intraday:11:30', 'US:2026-11-27:post_market:13:30']);
    });

    it('is due inside the grace window only, and only the latest slot', () => {
        expect(dueSlot(US, cfg, new Date('2026-12-10T13:29:00Z'))).toBeNull(); // 08:29 local
        expect(dueSlot(US, cfg, new Date('2026-12-10T13:31:00Z'))?.kind).toBe('pre_market');
        expect(dueSlot(US, cfg, new Date('2026-12-10T15:00:00Z'))).toBeNull(); // 10:00: pre-market grace (90 min) over
        expect(dueSlot(US, cfg, new Date('2026-12-10T17:00:00Z'))?.id).toBe('US:2026-12-10:intraday:11:30');
        expect(dueSlot(US, cfg, new Date('2026-12-10T21:45:00Z'))?.kind).toBe('post_market'); // 16:45
        // asleep from 08:00 until 20:00 local: the missed pre-market and intraday slots are not replayed
        expect(dueSlot(US, cfg, new Date('2026-12-11T01:00:00Z'))).toBeNull();
        expect(dueSlot(US, { preMarketMinutes: null, intradayEveryMinutes: null, postMarketMinutes: null }, new Date('2026-12-10T13:31:00Z'))).toBeNull();
    });

    it('finds the next slot past weekends and holidays', () => {
        // Thursday 24 Dec 2026 after the post-market slot: Christmas is closed, next is Monday 28 Dec pre-market
        expect(nextSlot(US, cfg, new Date('2026-12-24T23:00:00Z'))?.id).toBe('US:2026-12-28:pre_market:08:30');
    });
});

describe('paper and live isolation', () => {
    it('never mixes paper with real money; unknown environments are refused', () => {
        expect(environmentsCompatible(['paper', 'paper']).ok).toBe(true);
        expect(environmentsCompatible(['live', 'manual']).ok).toBe(true);
        expect(environmentsCompatible(['paper', 'live']).ok).toBe(false);
        expect(environmentsCompatible(['paper', 'manual']).ok).toBe(false);
        expect(environmentsCompatible(['unknown']).ok).toBe(false);
    });
});
