import { describe, expect, it } from 'vitest';
import { aggregate, evaluateOutcome, type OutcomeInput } from '@/lib/research/outcomes';
import { briefingSlotsFor, calendarWarning, dueBriefing, nextBriefing, type BriefingSchedule } from '@/lib/research/schedule';
import { discoveryScore, discoveryUniverse } from '@/lib/research/discovery.server';
import type { Bar } from '@/lib/market-history/types';

const bar = (d: string, o: number, h: number, l: number, c: number): Bar => ({ d, o, h, l, c, v: 1000 });
const base = (bars: Bar[], o: Partial<OutcomeInput> = {}): OutcomeInput => ({
    createdDate: '2026-11-02', expiresDate: '2026-11-06', entryHigh: 100, entryLow: 98, stop: 95, riskMethod: 'stop_loss', assumedDrawdown: null, target: 110,
    horizonBars: 20, bars, splits: [], benchmark: null, asOf: '2026-12-31', costs: { slippagePct: 0, feePct: 0 }, ...o,
});

describe('outcomes', () => {
    it('ignores bars on or before the recommendation date (no look-ahead)', () => {
        const o = evaluateOutcome(base([bar('2026-11-02', 90, 120, 90, 100), bar('2026-11-03', 103, 104, 102, 103)]));
        expect(o.status).toBe('pending');
    });
    it('fills at the top of the range, or at the open on a gap down; then hits the target', () => {
        const o = evaluateOutcome(base([bar('2026-11-03', 102, 103, 99.5, 101), bar('2026-11-04', 101, 111, 100, 110)]));
        expect(o).toMatchObject({ status: 'target', entryPrice: 100, exitPrice: 110, rMultiple: 2, entryDate: '2026-11-03', exitDate: '2026-11-04' });
        const gap = evaluateOutcome(base([bar('2026-11-03', 97, 98, 96, 97), bar('2026-11-04', 97, 112, 97, 111)]));
        expect(gap.entryPrice).toBe(97);
    });
    it('a gap through the stop exits at the open: the loss exceeds the planned risk', () => {
        const o = evaluateOutcome(base([bar('2026-11-03', 100, 101, 99, 100), bar('2026-11-04', 92, 93, 90, 91)]));
        expect(o).toMatchObject({ status: 'stopped', exitPrice: 92 });
        expect(o.rMultiple).toBeCloseTo(-8 / 5, 10);
    });
    it('a bar touching stop and target is ambiguous and resolved as the stop (conservative)', () => {
        const o = evaluateOutcome(base([bar('2026-11-03', 100, 100, 99, 100), bar('2026-11-04', 100, 111, 94, 105)]));
        expect(o).toMatchObject({ status: 'stopped', ambiguous: true, exitPrice: 95 });
        expect(o.notes.join(' ')).toMatch(/same bar/);
    });
    it('entry and stop on the same bar is ambiguous; the entry bar never counts a target', () => {
        expect(evaluateOutcome(base([bar('2026-11-03', 101, 101, 94, 96)]))).toMatchObject({ status: 'stopped', ambiguous: true });
        expect(evaluateOutcome(base([bar('2026-11-03', 100, 115, 99, 112)])).status).toBe('open');
    });
    it('unfilled after expiry, time exit at the horizon, open before it', () => {
        expect(evaluateOutcome(base([bar('2026-11-03', 105, 106, 104, 105), bar('2026-11-09', 105, 106, 104, 105)])).status).toBe('unfilled');
        const flat = [bar('2026-11-03', 100, 101, 99, 100), bar('2026-11-04', 100, 102, 99, 101), bar('2026-11-05', 101, 103, 100, 102)];
        expect(evaluateOutcome(base(flat, { horizonBars: 2 }))).toMatchObject({ status: 'time_exit', exitPrice: 102, exitDate: '2026-11-05' });
        expect(evaluateOutcome(base(flat, { horizonBars: 5 }))).toMatchObject({ status: 'open', exitDate: null });
    });
    it('adjusts levels for later splits and records MFE, MAE, costs and benchmark-relative return', () => {
        const o = evaluateOutcome(base([bar('2026-11-03', 50, 51, 49.5, 50), bar('2026-11-04', 50, 55.5, 49, 55)], { splits: [{ d: '2026-11-03', ratio: 2 }], costs: { slippagePct: 0.001, feePct: 0.0005 }, benchmark: [bar('2026-11-02', 1, 1, 1, 400), bar('2026-11-03', 1, 1, 1, 400), bar('2026-11-04', 1, 1, 1, 404)] }));
        expect(o.splitFactor).toBe(2);
        expect(o.status).toBe('target');
        expect(o.entryPrice).toBeCloseTo(50 * 1.001, 10);
        expect(o.exitPrice).toBeCloseTo(55 * 0.999, 10);
        expect(o.returnPct).toBeCloseTo((55 * 0.999) / (50 * 1.001) - 1 - 0.001, 10);
        expect(o.benchmarkPct).toBeCloseTo(0.01, 10);
        expect(o.maePct).toBeCloseTo(49 / 50 - 1, 10);
    });
    it('missing data is kept as no_data (survivorship), and small samples carry a warning', () => {
        expect(evaluateOutcome(base([])).status).toBe('no_data');
        const s = aggregate([evaluateOutcome(base([])), evaluateOutcome(base([bar('2026-11-03', 102, 103, 99.5, 101), bar('2026-11-04', 101, 111, 100, 110)]))]);
        expect(s).toMatchObject({ total: 2, resolved: 1, winRate: 1, expectancyR: 2 });
        expect(s.byStatus.no_data).toBe(1);
        expect(s.sampleWarning).toMatch(/too few to draw conclusions/);
    });
    it('non-stop risk methods: R from the assumed drawdown; no stop exit', () => {
        const o = evaluateOutcome(base([bar('2026-11-03', 100, 101, 99, 100), bar('2026-11-04', 100, 101, 80, 85)], { riskMethod: 'thesis_review', stop: null, assumedDrawdown: 0.25, horizonBars: 1 }));
        expect(o.status).toBe('time_exit');
        expect(o.rMultiple).toBeCloseTo(-15 / 25, 10);
    });
});

describe('briefing schedule', () => {
    const s: BriefingSchedule = { enabled: true, calendar: 'US', preMarketMinutes: 75, intradayEveryMinutes: null, postMarketMinutes: 45, weekly: { weekday: 0, time: '10:00' }, cryptoWeekend: { times: ['09:00'], tz: 'UTC' } };
    it('uses exchange time zones across DST and skips holidays', () => {
        expect(briefingSlotsFor(s, '2026-07-15').map((x) => [x.kind, x.at.toISOString()])).toEqual([['pre_market', '2026-07-15T12:15:00.000Z'], ['post_market', '2026-07-15T20:45:00.000Z']]);
        expect(briefingSlotsFor(s, '2026-12-15')[0].at.toISOString()).toBe('2026-12-15T13:15:00.000Z');
        expect(briefingSlotsFor(s, '2026-12-25')).toEqual([]); // Christmas
    });
    it('weekly deep research and crypto weekend updates on weekends', () => {
        expect(briefingSlotsFor(s, '2026-12-13').map((x) => x.kind).sort()).toEqual(['crypto_weekend', 'weekly']); // Sunday
        expect(briefingSlotsFor(s, '2026-12-12').map((x) => x.kind)).toEqual(['crypto_weekend']); // Saturday
    });
    it('due within the grace window only, never when disabled', () => {
        expect(dueBriefing(s, new Date('2026-12-15T13:20:00Z'))?.kind).toBe('pre_market');
        expect(dueBriefing(s, new Date('2026-12-15T16:00:00Z'))).toBeNull();
        expect(dueBriefing({ ...s, enabled: false }, new Date('2026-12-15T13:20:00Z'))).toBeNull();
        expect(nextBriefing(s, new Date('2026-12-24T22:00:00Z'))?.kind).toBe('crypto_weekend'); // Sat 26th, skipping Christmas
    });
    it('flags calendars without holiday data', () => {
        expect(calendarWarning('US')).toBeNull();
        expect(calendarWarning('LSE')).toMatch(/holidays are not modelled/);
    });
});

describe('discovery', () => {
    const ev = (trend: string, rs: number | null, hits: string[]) => ({ evaluation: { trend: { label: trend }, relativeStrength: rs === null ? null : { r63: rs } } as never, screens: { hits: hits.map((id) => ({ id, label: id, strength: 1, detail: '' })) } as never });
    it('a falling price alone never qualifies or scores', () => {
        expect(discoveryScore(ev('downtrend', 0.2, ['oversold', 'drawdown'])).eligible).toBe(false);
        expect(discoveryScore(ev('sideways', -0.05, ['oversold', 'drawdown'])).eligible).toBe(false);
        const a = discoveryScore(ev('uptrend', 0.1, ['oversold', 'drawdown']));
        const b = discoveryScore(ev('uptrend', 0.1, ['breakout', 'rs_improvement']));
        expect(b.score!).toBeGreaterThan(a.score!);
        expect(a.score).toBeCloseTo(0.5 + 0.5, 10); // trend + capped relative strength, nothing for oversold/drawdown
    });
    it('the universe is deterministic, themed and excludes what you already hold or watch', () => {
        const u = discoveryUniverse({ theme: 'ai_semis', interests: '', heldSectors: [], exclude: new Set(['NVDA']) });
        expect(u).not.toContain('NVDA');
        expect(u.slice(0, 3)).toEqual(['SMH', 'AVGO', 'AMD']); // template symbols first, in template order
        expect(u.length).toBeLessThanOrEqual(20);
        expect(discoveryUniverse({ theme: 'ai_semis', interests: '', heldSectors: [], exclude: new Set() })).toEqual(discoveryUniverse({ theme: 'ai_semis', interests: '', heldSectors: [], exclude: new Set() }));
    });
});
