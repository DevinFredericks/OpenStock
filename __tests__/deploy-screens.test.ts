import { describe, expect, it } from 'vitest';
import { DEFAULT_SCREENING, mergeScreening, runScreens, type ScreenContext } from '@/lib/analysis/screens';
import { evaluate, type TechnicalEvaluation } from '@/lib/analysis/evaluate';
import { allocateCash, mandateStatus, type LedgerInput, type MandateConfig } from '@/lib/deploy/mandate';
import { floorTo, sizePosition, type SizingInput } from '@/lib/deploy/sizing';
import { PROFILE_TEMPLATES, validateProfile } from '@/lib/strategy/profiles';
import type { Bar, PriceHistory } from '@/lib/market-history/types';
import aapl from './fixtures/aapl-daily.json';

// ---- Screens ----

const baseEval = (): TechnicalEvaluation => {
    const bars = aapl.bars as Bar[];
    const h: PriceHistory = {
        provider: 'yahoo', providerSymbol: 'AAPL', currency: 'USD', exchangeTz: 'America/New_York', adjustment: 'split', bars, partial: null, splits: [], dividends: [],
        fetchedAt: '2026-12-11T00:00:00Z', lastBarDate: bars[bars.length - 1].d, expectedLastDate: bars[bars.length - 1].d, status: 'fresh', error: null, demo: false,
    };
    return evaluate({ history: h, benchmark: { symbol: 'SPY', bars }, now: new Date('2026-12-11T15:00:00Z') });
};
// Start from a real evaluation, then set exactly the fields a rule reads
const withE = (over: (e: TechnicalEvaluation) => void) => { const e = structuredClone(baseEval()); over(e); return e; };
const ctx = (o: Partial<ScreenContext> = {}): ScreenContext => ({ isHolding: false, planStatus: null, position: null, hasBrokerStop: false, hasPlannedStop: false, ...o });

describe('screeners', () => {
    it('approaching entry: inside the range, near it, or not', () => {
        const inside = runScreens(withE((e) => { e.plan.distanceToEntry = 0; }), ctx({ planStatus: 'watching' }));
        expect(inside.hits.find((h) => h.id === 'approaching_entry')?.strength).toBe(1);
        const near = runScreens(withE((e) => { e.plan.distanceToEntry = 0.025; }), ctx({ planStatus: 'ready' }));
        expect(near.hits.find((h) => h.id === 'approaching_entry')?.strength).toBeCloseTo(0.5, 10);
        const far = runScreens(withE((e) => { e.plan.distanceToEntry = 0.2; }), ctx({ planStatus: 'ready' }));
        expect(far.hits.some((h) => h.id === 'approaching_entry')).toBe(false);
        // an active (entered) plan is not "approaching entry"
        const active = runScreens(withE((e) => { e.plan.distanceToEntry = 0; }), ctx({ planStatus: 'active' }));
        expect(active.notEvaluated.find((n) => n.id === 'approaching_entry')?.reason).toMatch(/no open investment plan/);
    });

    it('oversold, drawdown, breakout with volume confirmation', () => {
        const r = runScreens(withE((e) => { e.rsi14 = 25; e.range52w.fromHigh = -0.3; e.breakout.brokeOut = true; e.breakout.highestClose50Prior = 300; e.relativeVolume20 = 2; }), ctx());
        expect(r.hits.map((h) => h.id).sort()).toEqual(expect.arrayContaining(['breakout', 'drawdown', 'oversold']));
        expect(r.hits.find((h) => h.id === 'drawdown')?.detail).toMatch(/30.0% below the 52-week high/);
        const noVol = runScreens(withE((e) => { e.breakout.brokeOut = true; e.relativeVolume20 = null; }), ctx());
        expect(noVol.notEvaluated.find((n) => n.id === 'breakout')?.reason).toMatch(/volume is unavailable/);
    });

    it('trend reversal needs a recent MACD cross while price is weak; MA recovery needs time below first', () => {
        const rev = runScreens(withE((e) => { e.macd.bullishCross = { barsAgo: 2, date: '2026-12-08', barsBelowBefore: 15 }; e.trend = { label: 'downtrend', rule: '' }; }), ctx());
        expect(rev.hits.some((h) => h.id === 'trend_reversal')).toBe(true);
        const strong = runScreens(withE((e) => { e.macd.bullishCross = { barsAgo: 2, date: 'x', barsBelowBefore: 15 }; e.trend = { label: 'strong_uptrend', rule: '' }; e.close = e.sma[200]! * 1.2; }), ctx());
        expect(strong.hits.some((h) => h.id === 'trend_reversal')).toBe(false);
        const rec = runScreens(withE((e) => { e.crosses.above200 = { barsAgo: 1, date: '2026-12-09', barsBelowBefore: 30 }; }), ctx());
        expect(rec.hits.find((h) => h.id === 'ma_recovery')?.detail).toMatch(/after 30 sessions below/);
        const blip = runScreens(withE((e) => { e.crosses.above200 = { barsAgo: 1, date: 'x', barsBelowBefore: 2 }; e.crosses.above50 = null; }), ctx());
        expect(blip.hits.some((h) => h.id === 'ma_recovery')).toBe(false);
    });

    it('holdings: risk review lists every reason found', () => {
        const r = runScreens(withE((e) => { e.trend = { label: 'downtrend', rule: '' }; e.price.value = 80; }), ctx({ isHolding: true, position: { quantity: 10, avgCost: 100 } }));
        const hit = r.hits.find((h) => h.id === 'holding_risk')!;
        expect(hit.detail).toMatch(/no broker stop and no planned stop/);
        expect(hit.detail).toMatch(/trend: downtrend/);
        expect(hit.detail).toMatch(/20.0% below cost/);
        // not a holding: the screener does not apply at all
        expect(runScreens(baseEval(), ctx()).notEvaluated.some((n) => n.id === 'holding_risk')).toBe(false);
    });

    it('score is a weighted heuristic, and is withheld when core data is missing', () => {
        const r = runScreens(withE((e) => { e.rsi14 = 15; }), ctx());
        expect(r.rankable).toBe(true);
        expect(r.score).toBeGreaterThan(0);
        expect(r.score).toBeLessThanOrEqual(100);
        const stale = runScreens(withE((e) => { e.source.status = 'stale'; e.source.lastBarDate = '2026-11-01'; }), ctx());
        expect(stale).toMatchObject({ rankable: false, score: null });
        expect(stale.notRankedReason).toMatch(/stale/);
        const short = runScreens(withE((e) => { e.sma[200] = null; }), ctx());
        expect(short.notRankedReason).toMatch(/200 completed sessions/);
    });

    it('weights and thresholds are configurable; weight 0 disables a screener', () => {
        const cfg = mergeScreening(DEFAULT_SCREENING, { thresholds: { rsiOversold: 50 }, weights: { drawdown: 0 } });
        const r = runScreens(withE((e) => { e.rsi14 = 45; e.range52w.fromHigh = -0.5; }), ctx(), cfg);
        expect(r.hits.some((h) => h.id === 'oversold')).toBe(true);
        expect(r.hits.some((h) => h.id === 'drawdown')).toBe(false);
        expect(mergeScreening(DEFAULT_SCREENING, { thresholds: { rsiOversold: NaN } }).thresholds.rsiOversold).toBe(30); // junk ignored
    });

    it('profile fit: trend and volatility limits are reported, not silently filtered', () => {
        const r = runScreens(withE((e) => { e.trend = { label: 'downtrend', rule: '' }; e.volatility.hv60 = 0.9; }), ctx({ allowedTrends: ['uptrend'], maxAnnualVolatility: 0.3 }));
        expect(r.profileFit.ok).toBe(false);
        expect(r.profileFit.reasons).toHaveLength(2);
    });
});

// ---- Strategy profiles ----

describe('strategy profiles', () => {
    it('six templates, all valid, with unverified fundamentals stored as text', () => {
        expect(PROFILE_TEMPLATES.map((p) => p.templateKey)).toEqual(['quality_long_term', 'discounted_growth', 'trend_following', 'commodities_metals', 'speculative_tech_crypto', 'capital_preservation']);
        for (const p of PROFILE_TEMPLATES) expect(validateProfile(p).ok).toBe(true);
    });
    it('rejects out-of-range rules', () => {
        const p = structuredClone(PROFILE_TEMPLATES[0]);
        p.risk.riskPerTradePct = 0.5;
        expect(validateProfile(p)).toMatchObject({ ok: false, error: expect.stringMatching(/Risk per trade/) });
        const q = structuredClone(PROFILE_TEMPLATES[0]);
        q.benchmark = 'not a symbol!';
        expect(validateProfile(q).ok).toBe(false);
    });
});

// ---- Position sizing ----

const sizing = (o: Partial<SizingInput> = {}): SizingInput => ({
    assetType: 'stock', direction: 'long', entry: 100, stop: 95, target: 120, multiplier: 1, increment: 1, fxToBase: 1,
    riskBudgetBase: 1000, maxPositionBase: null, existingExposureBase: 0, availableCapitalBase: null,
    feePerUnit: 0, feePct: 0, minFee: 0, slippagePct: 0, minRewardRisk: null, ...o,
});

describe('position sizing', () => {
    it('risk budget / risk per unit, rounded down', () => {
        const r = sizePosition(sizing());
        if (!r.supported) throw new Error(r.reason);
        expect(r.byRisk).toBe(200); // 1000 / 5
        expect(r.quantity).toBe(200);
        expect(r.binding).toBe('risk');
        expect(r.capitalRequiredBase).toBe(20_000);
        expect(r.riskAtStopBase).toBe(1000);
        expect(r.rewardBase).toBe(4000);
        expect(r.rewardRisk).toBe(4);
    });

    it('allocation limit net of existing exposure, and available capital, can bind', () => {
        const a = sizePosition(sizing({ maxPositionBase: 15_000, existingExposureBase: 5_000 }));
        if (!a.supported) throw new Error();
        expect(a.byAllocation).toBe(100);
        expect(a.quantity).toBe(100);
        expect(a.binding).toBe('allocation');
        const c = sizePosition(sizing({ availableCapitalBase: 4_550 }));
        if (!c.supported) throw new Error();
        expect(c.quantity).toBe(45);
        expect(c.binding).toBe('capital');
        const none = sizePosition(sizing({ maxPositionBase: 5_000, existingExposureBase: 6_000 }));
        if (!none.supported) throw new Error();
        expect(none.quantity).toBe(0);
        expect(none.violations.join(' ')).toMatch(/No allocation room/);
    });

    it('fees and slippage reduce the size and are inside the estimated risk', () => {
        const r = sizePosition(sizing({ slippagePct: 0.001, feePerUnit: 0.005, minFee: 1 }));
        if (!r.supported) throw new Error();
        // per unit: 5 + 0.001*(195) = 5.195; q*5.195 + 2*max(1, q*0.005) <= 1000 -> q = 192 (192*5.195=997.44 + 2 = 999.44)
        expect(r.quantity).toBe(192);
        expect(r.riskAtStopBase).toBeCloseTo(999.44, 6);
        expect(r.riskAtStopBase).toBeLessThanOrEqual(1000);
    });

    it('currency conversion and contract multipliers', () => {
        // EUR instrument, USD mandate at 1.10; a multiplier of 10 (e.g. a fund unit class quoted per 10)
        const r = sizePosition(sizing({ fxToBase: 1.1, multiplier: 10, riskBudgetBase: 1100 }));
        if (!r.supported) throw new Error();
        expect(r.perUnitRiskBase).toBeCloseTo(55, 10); // 5 * 10 * 1.1
        expect(r.quantity).toBe(20);
        expect(r.capitalRequiredBase).toBeCloseTo(22_000, 6);
        expect(sizePosition(sizing({ fxToBase: null }))).toMatchObject({ supported: false, reason: expect.stringMatching(/1:1/) });
    });

    it('shorts: stop above entry, reward below; wrong-side stops are refused', () => {
        const r = sizePosition(sizing({ direction: 'short', entry: 100, stop: 104, target: 88 }));
        if (!r.supported) throw new Error();
        expect(r.quantity).toBe(250);
        expect(r.rewardRisk).toBe(3);
        expect(r.notes.join(' ')).toMatch(/margin/);
        expect(sizePosition(sizing({ direction: 'short', stop: 95 }))).toMatchObject({ supported: false });
        expect(sizePosition(sizing({ direction: 'long', stop: 105 }))).toMatchObject({ supported: false });
    });

    it('fractional crypto increments; unsupported types are refused; reward-to-risk minimum flagged', () => {
        const c = sizePosition(sizing({ assetType: 'crypto', entry: 60_000, stop: 57_000, target: 70_000, increment: 0.0001, riskBudgetBase: 500 }));
        if (!c.supported) throw new Error();
        expect(c.quantity).toBe(0.1666);
        expect(floorTo(0.3, 0.1)).toBe(0.3);
        expect(sizePosition(sizing({ assetType: 'option' }))).toMatchObject({ supported: false, reason: expect.stringMatching(/not supported/) });
        const low = sizePosition(sizing({ target: 104, minRewardRisk: 3 }));
        if (!low.supported) throw new Error();
        expect(low.violations.join(' ')).toMatch(/below the minimum 3/);
        expect(low.notes[0]).toMatch(/not a guaranteed maximum loss/);
    });
});

// ---- Mandates ----

const mandate = (o: Partial<MandateConfig> = {}): MandateConfig => ({
    id: 'm1', name: 'Core', budget: 100_000, baseCurrency: 'USD', startDate: '2026-12-01', horizonDays: 90, minCashReserve: 5_000,
    maxPositionPct: 0.1, maxSectorPct: 0.3, maxAggregateRiskPct: 0.05, riskPerTrade: { basis: 'budget', value: 0.01 }, minRewardRisk: 3,
    pacing: { daily: null, weekly: null }, recycle: 'cost', accountIds: ['A'], priority: 1, ...o,
});
const ledger = (o: Partial<LedgerInput> = {}): LedgerInput => ({ openings: [], buys: [], sells: [], pending: [], holdings: [], ...o });

describe('mandates', () => {
    it('purchases, commitments and the reserve reduce what remains', () => {
        const s = mandateStatus(mandate(), ledger({
            buys: [{ ref: 'e1', conid: 1, time: '2026-12-05T15:00:00Z', costBase: 8_000 }],
            pending: [{ ref: 'o2', amountBase: 3_000, conditional: false }, { ref: 'o3', amountBase: 2_000, conditional: true }],
        }), '2026-12-11');
        expect(s.purchasesBase).toBe(8_000);
        expect(s.committedBase).toBe(3_000);
        expect(s.conditionalBase).toBe(2_000); // shown, not subtracted
        expect(s.remainingBase).toBe(100_000 - 8_000 - 3_000 - 5_000);
        expect(s.riskBudgetBase).toBe(1_000);
        expect(s.horizon).toEqual({ endDate: '2027-03-01', daysLeft: 80, elapsed: 10 });
    });

    it('partial fill: the filled part is a purchase, only the remainder stays committed; a cancelled order commits nothing', () => {
        // order for 100 @ 50 filled 40: the fill is assigned through the order, the remaining 60 are pending
        const partial = mandateStatus(mandate(), ledger({ buys: [{ ref: 'fill-40', conid: 7, time: '2026-12-10T15:00:00Z', costBase: 2_000 }], pending: [{ ref: 'perm-9', amountBase: 3_000, conditional: false }] }), '2026-12-11');
        expect(partial.purchasesBase + partial.committedBase).toBe(5_000); // never 100 x 50 counted twice
        // then cancelled: the order leaves `pending`, the fill stays
        const cancelled = mandateStatus(mandate(), ledger({ buys: [{ ref: 'fill-40', conid: 7, time: '2026-12-10T15:00:00Z', costBase: 2_000 }] }), '2026-12-11');
        expect(cancelled.committedBase).toBe(0);
        expect(cancelled.purchasesBase).toBe(2_000);
    });

    it('an assigned holding counts once: earlier fills in the same contract are inside its cost', () => {
        const s = mandateStatus(mandate(), ledger({
            openings: [{ ref: 'pos-1', conid: 7, instrumentId: 'i7', asOf: '2026-12-10T20:00:00Z', costBase: 10_000 }],
            buys: [{ ref: 'old', conid: 7, time: '2026-12-10T15:00:00Z', costBase: 10_000 }, { ref: 'new', conid: 7, time: '2026-12-11T15:00:00Z', costBase: 1_000 }],
        }), '2026-12-11');
        expect(s.purchasesBase).toBe(11_000);
        expect(s.excludedBeforeOpening).toEqual(['old']);
    });

    it('recycling rules for sales', () => {
        const sells = [{ ref: 's1', conid: 1, time: '2026-12-09T15:00:00Z', proceedsBase: 12_000, costBase: 10_000 }];
        const buys = [{ ref: 'b1', conid: 1, time: '2026-12-02T15:00:00Z', costBase: 10_000 }];
        expect(mandateStatus(mandate({ recycle: 'none' }), ledger({ buys, sells }), '2026-12-11').returnedBase).toBe(0);
        expect(mandateStatus(mandate({ recycle: 'cost' }), ledger({ buys, sells }), '2026-12-11').returnedBase).toBe(10_000);
        const p = mandateStatus(mandate({ recycle: 'proceeds' }), ledger({ buys, sells }), '2026-12-11');
        expect(p.returnedBase).toBe(12_000);
        expect(p.realizedBase).toBe(2_000);
    });

    it('constraints: position, sector, aggregate risk, missing stops, over-deployment', () => {
        const s = mandateStatus(mandate(), ledger({
            buys: [{ ref: 'b', conid: 1, time: '2026-12-02T15:00:00Z', costBase: 99_000 }],
            holdings: [
                { ref: 'h1', symbol: 'AAA', sector: 'Tech', marketValueBase: 20_000, costBase: 18_000, riskBase: 4_000, riskSource: 'broker' },
                { ref: 'h2', symbol: 'BBB', sector: 'Tech', marketValueBase: 15_000, costBase: 15_000, riskBase: 2_000, riskSource: 'planned' },
                { ref: 'h3', symbol: 'CCC', sector: null, marketValueBase: 5_000, costBase: 5_000, riskBase: null, riskSource: 'none' },
            ],
        }), '2026-12-11');
        const v = s.violations.join(' | ');
        expect(v).toMatch(/Over-deployed/);
        expect(v).toMatch(/AAA is 20.0% of the budget/);
        expect(v).toMatch(/Tech is 35.0%/);
        expect(v).toMatch(/risk to stops 6.00%/);
        expect(v).toMatch(/No stop to estimate risk for: CCC/);
        expect(s.riskUnknown).toEqual(['CCC']);
    });

    it('pacing: allowances accrue daily or weekly and unused amounts roll forward', () => {
        const s = mandateStatus(mandate({ pacing: { daily: 2_000, weekly: null } }), ledger({ buys: [{ ref: 'b', conid: 1, time: '2026-12-03T15:00:00Z', costBase: 5_000 }] }), '2026-12-11');
        expect(s.pace).toEqual({ allowedToDateBase: 22_000, usedBase: 5_000, remainingPaceBase: 17_000 }); // 11 days x 2,000
        const w = mandateStatus(mandate({ pacing: { daily: null, weekly: 10_000 } }), ledger(), '2026-12-15');
        expect(w.pace?.allowedToDateBase).toBe(30_000); // weeks 1-3
        const before = mandateStatus(mandate({ pacing: { daily: 2_000, weekly: null } }), ledger(), '2026-11-30');
        expect(before.pace?.allowedToDateBase).toBe(0); // not started: nothing to deploy, and that is a valid outcome
    });

    it('risk per trade on equity needs every holding valued', () => {
        const ok = mandateStatus(mandate({ riskPerTrade: { basis: 'equity', value: 0.01 } }), ledger({ holdings: [{ ref: 'h', symbol: 'A', sector: null, marketValueBase: 12_000, costBase: 10_000, riskBase: 500, riskSource: 'broker' }] }), '2026-12-11');
        expect(ok.riskBudgetBase).toBe(1_020); // (100,000 + 2,000 unrealized) x 1%
        const gap = mandateStatus(mandate({ riskPerTrade: { basis: 'equity', value: 0.01 } }), ledger({ holdings: [{ ref: 'h', symbol: 'A', sector: null, marketValueBase: null, costBase: 10_000, riskBase: null, riskSource: 'none' }] }), '2026-12-11');
        expect(gap.riskBudgetBase).toBeNull();
        expect(gap.riskBudgetReason).toMatch(/equity basis/);
    });

    it('several mandates never share the same cash', () => {
        const r = allocateCash([
            { id: 'growth', priority: 2, remainingBase: 60_000, paceRemainingBase: null, accountIds: ['A'] },
            { id: 'core', priority: 1, remainingBase: 50_000, paceRemainingBase: null, accountIds: ['A', 'B'] },
            { id: 'spec', priority: 3, remainingBase: 10_000, paceRemainingBase: 4_000, accountIds: ['B'] },
        ], { A: 70_000, B: 10_000 });
        expect(r.fundable).toEqual({ core: 50_000, growth: 20_000, spec: 4_000 });
        expect(r.shortfall).toEqual({ core: 0, growth: 40_000, spec: 0 });
        expect(r.cashLeft).toEqual({ A: 0, B: 6_000 });
        const total = Object.values(r.fundable).reduce((a, b) => a + b, 0);
        expect(total).toBeLessThanOrEqual(80_000);
    });
});
