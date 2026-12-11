// The deterministic technical evaluation of one instrument: indicators, trend, levels and plan distances.
// Pure. Every value that cannot be computed from the data available is null and listed in `insufficient` with
// the reason; nothing is estimated in its place.

import { addDays } from '@/lib/market-history/calendar';
import type { Bar, PriceHistory } from '@/lib/market-history/types';
import { atr, ema, historicalVolatility, lastNum, macd, relativeVolume, rsi, slope, sma, type Series } from '@/lib/analysis/indicators';
import { DEFAULT_LEVEL_PARAMS, supportResistance, type Level } from '@/lib/analysis/levels';
import { distanceToEntry, plannedEntry, rewardToRisk } from '@/lib/terminal/calc';

export const EVALUATION_VERSION = 1;

export type TrendLabel = 'strong_uptrend' | 'uptrend' | 'sideways' | 'downtrend' | 'strong_downtrend' | 'insufficient_data';

export const TREND_LABELS: Record<TrendLabel, string> = {
    strong_uptrend: 'Strong uptrend',
    uptrend: 'Uptrend',
    sideways: 'Sideways / mixed',
    downtrend: 'Downtrend',
    strong_downtrend: 'Strong downtrend',
    insufficient_data: 'Insufficient data',
};

export type PlanInput = { entryLow: number | null; entryHigh: number | null; stop: number | null; target: number | null };
export type PositionInput = { quantity: number; avgCost: number };

export type EvaluationInput = {
    history: PriceHistory;
    benchmark?: { symbol: string; bars: Bar[] } | null;
    plan?: PlanInput | null;
    position?: PositionInput | null;
    brokerStops?: number[]; // active protective stop triggers from IBKR
    now: Date;
};

export type Cross = { barsAgo: number; date: string; barsBelowBefore: number } | null;

export type TechnicalEvaluation = {
    version: number;
    evaluatedAt: string;
    source: { provider: string; providerSymbol: string; currency: string | null; adjustment: string; fetchedAt: string | null; status: PriceHistory['status']; lastBarDate: string | null; expectedLastDate: string | null; demo: boolean; error: string | null };
    barsUsed: number;
    price: { value: number | null; date: string | null; intraday: boolean }; // latest: today's forming bar if any, else last close
    close: number | null; // last completed session
    sma: { 20: number | null; 50: number | null; 200: number | null };
    ema: { 12: number | null; 26: number | null; 50: number | null };
    rsi14: number | null;
    macd: { macd: number | null; signal: number | null; histogram: number | null; bullishCross: Cross; bearishCross: Cross };
    atr14: number | null;
    atrPct: number | null;
    relativeVolume20: number | null;
    range52w: { high: number | null; low: number | null; fromHigh: number | null; fromLow: number | null; complete: boolean };
    drawdown: { from52wHigh: number | null; from3mHigh: number | null };
    volatility: { hv20: number | null; hv60: number | null };
    slopes: { sma50: number | null; sma200: number | null }; // change over 20 sessions
    crosses: { above50: Cross; above200: Cross; below50: Cross };
    breakout: { highestClose50Prior: number | null; brokeOut: boolean | null };
    relativeStrength: {
        benchmark: string;
        r63: number | null; r126: number | null; r252: number | null; // asset vs benchmark: (1+ra)/(1+rb)-1
        lineChange21: number | null; // change of price/benchmark ratio over 21 sessions
        r63Change21: number | null; // r63 now minus r63 21 sessions ago
        alignedBars: number;
    } | null;
    trend: { label: TrendLabel; rule: string };
    levels: { supports: Level[]; resistances: Level[]; tolerance: number | null; method: string };
    plan: {
        entry: number | null; distanceToEntry: number | null; inEntryRange: boolean | null;
        distanceToPlannedStop: number | null; distanceToBrokerStop: number | null; nearestBrokerStop: number | null;
        plannedRewardRisk: number | null; // from the planned entry (midpoint of the range)
        rewardRiskFromPrice: number | null; // if entered at the latest price
    };
    insufficient: { field: string; reason: string }[];
    warnings: string[];
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// Bars since `a` last crossed above `b` (a[i-1] <= b[i-1] and a[i] > b[i]) within `window`, with how many bars a
// had been at or below b before that cross.
export function lastCrossAbove(a: Series, b: Series, dates: string[], window: number): Cross {
    const n = a.length;
    for (let i = n - 1; i >= Math.max(1, n - window); i--) {
        if (isNum(a[i]) && isNum(b[i]) && isNum(a[i - 1]) && isNum(b[i - 1]) && a[i - 1]! <= b[i - 1]! && a[i]! > b[i]!) {
            let below = 0;
            for (let j = i - 1; j >= 0 && isNum(a[j]) && isNum(b[j]) && a[j]! <= b[j]!; j--) below++;
            return { barsAgo: n - 1 - i, date: dates[i], barsBelowBefore: below };
        }
    }
    return null;
}
const negate = (s: Series): Series => s.map((v) => (isNum(v) ? -v : null));

export function classifyTrend(close: number | null, s50: number | null, s200: number | null, slope50: number | null, slope200: number | null): { label: TrendLabel; rule: string } {
    if (!isNum(close) || !isNum(s50) || !isNum(s200)) return { label: 'insufficient_data', rule: 'needs 200 completed sessions for SMA 200' };
    if (close > s50 && s50 > s200 && isNum(slope50) && isNum(slope200) && slope50 > 0 && slope200 > 0) return { label: 'strong_uptrend', rule: 'close > SMA50 > SMA200, both averages rising over 20 sessions' };
    if (close < s50 && s50 < s200 && isNum(slope50) && isNum(slope200) && slope50 < 0 && slope200 < 0) return { label: 'strong_downtrend', rule: 'close < SMA50 < SMA200, both averages falling over 20 sessions' };
    if (close > s200 && s50 > s200) return { label: 'uptrend', rule: 'close and SMA50 above SMA200' };
    if (close < s200 && s50 < s200) return { label: 'downtrend', rule: 'close and SMA50 below SMA200' };
    return { label: 'sideways', rule: 'price and averages disagree (neither up- nor downtrend rule met)' };
}

// Return over the last `n` sessions of aligned closes.
const ret = (xs: number[], n: number): number | null => (xs.length > n ? xs[xs.length - 1] / xs[xs.length - 1 - n] - 1 : null);

export function evaluate(input: EvaluationInput): TechnicalEvaluation {
    const h = input.history;
    const bars = h.bars;
    const closes = bars.map((b) => b.c);
    const dates = bars.map((b) => b.d);
    const insufficient: TechnicalEvaluation['insufficient'] = [];
    const warnings: string[] = [];
    const need = (field: string, n: number, have = bars.length) => {
        if (have < n) insufficient.push({ field, reason: `needs ${n} completed sessions, has ${have}` });
    };

    if (h.demo) warnings.push('DEMO data from the mock IBKR service: not market data');
    if (h.status === 'stale') warnings.push(`Price history is stale: last bar ${h.lastBarDate ?? 'none'}, expected ${h.expectedLastDate ?? 'unknown'}`);
    if (h.error) warnings.push(`Last refresh failed: ${h.error}`);
    if (h.partial) warnings.push(`Today's bar (${h.partial.d}) is still forming: indicators use completed sessions; the latest price uses today's`);

    const s20 = sma(closes, 20), s50 = sma(closes, 50), s200 = sma(closes, 200);
    const e12 = ema(closes, 12), e26 = ema(closes, 26), e50 = ema(closes, 50);
    need('SMA 20', 20); need('SMA 50', 50); need('SMA 200', 200); need('EMA 50', 50);
    const r = rsi(closes, 14); need('RSI 14', 15);
    const m = macd(closes); need('MACD signal', 34);
    const a = atr(bars, 14); need('ATR 14', 14);
    const close = closes.length ? closes[closes.length - 1] : null;
    const atr14 = lastNum(a);
    const volumes = bars.map((b) => b.v);
    const rv = relativeVolume(volumes, 20);
    if (rv === null) insufficient.push({ field: 'Relative volume', reason: bars.length < 21 ? 'needs 21 sessions' : 'volume not reported for every one of the last 21 sessions' });

    // 52 weeks by calendar: the window starts 364 days before the last bar
    let range52: TechnicalEvaluation['range52w'] = { high: null, low: null, fromHigh: null, fromLow: null, complete: false };
    if (bars.length && close !== null) {
        const from = addDays(bars[bars.length - 1].d, -364);
        const win = bars.filter((b) => b.d >= from);
        const complete = bars[0].d <= from;
        const high = Math.max(...win.map((b) => b.h));
        const low = Math.min(...win.map((b) => b.l));
        range52 = complete
            ? { high, low, fromHigh: close / high - 1, fromLow: close / low - 1, complete }
            : { high: null, low: null, fromHigh: null, fromLow: null, complete };
        if (!complete) insufficient.push({ field: '52-week range', reason: `history starts ${bars[0].d}, needs ${from} or earlier` });
    }
    const high63 = bars.length >= 63 ? Math.max(...bars.slice(-63).map((b) => b.h)) : null;
    if (high63 === null) insufficient.push({ field: '3-month high', reason: 'needs 63 sessions' });

    const slope50 = slope(s50, 20), slope200 = slope(s200, 20);
    if (slope200 === null) need('SMA 200 slope', 220);

    const hv20 = historicalVolatility(closes, 20), hv60 = historicalVolatility(closes, 60);
    need('Volatility (60d)', 61);

    const priorHigh50 = bars.length > 50 ? Math.max(...closes.slice(-51, -1)) : null;

    // Relative strength against the benchmark on dates both have
    let rs: TechnicalEvaluation['relativeStrength'] = null;
    if (input.benchmark) {
        const bm = new Map(input.benchmark.bars.map((b) => [b.d, b.c]));
        const pairs = bars.filter((b) => bm.has(b.d)).map((b) => ({ a: b.c, b: bm.get(b.d)! }));
        const as = pairs.map((p) => p.a), bs = pairs.map((p) => p.b);
        const rel = (n: number) => { const ra = ret(as, n), rb = ret(bs, n); return ra === null || rb === null ? null : (1 + ra) / (1 + rb) - 1; };
        const line = pairs.map((p) => p.a / p.b);
        const r63Then = pairs.length > 84 ? (as[as.length - 22] / as[as.length - 85]) / (bs[bs.length - 22] / bs[bs.length - 85]) - 1 : null;
        const r63 = rel(63);
        rs = {
            benchmark: input.benchmark.symbol,
            r63, r126: rel(126), r252: rel(252),
            lineChange21: line.length > 21 ? line[line.length - 1] / line[line.length - 22] - 1 : null,
            r63Change21: r63 !== null && r63Then !== null ? r63 - r63Then : null,
            alignedBars: pairs.length,
        };
        if (pairs.length < 253) insufficient.push({ field: 'Relative strength (12 months)', reason: `needs 253 sessions shared with ${input.benchmark.symbol}, has ${pairs.length}` });
    } else {
        insufficient.push({ field: 'Relative strength', reason: 'benchmark history unavailable' });
    }

    const trend = classifyTrend(close, lastNum(s50), lastNum(s200), slope50, slope200);
    const lv = supportResistance(bars, atr14);

    // Latest price: today's forming bar when there is one, else the last completed close
    const price = h.partial ? h.partial.c : close;
    const plan = input.plan ?? null;
    const entry = plan ? plannedEntry(plan.entryLow, plan.entryHigh) : null;
    const dEntry = plan ? distanceToEntry(price, plan.entryLow, plan.entryHigh) : null;
    const long = plan && isNum(plan.stop) && isNum(entry) ? plan.stop < entry : (input.position ? input.position.quantity > 0 : true);
    const distStop = (stop: number | null | undefined) => (isNum(price) && price > 0 && isNum(stop) ? (long ? (price - stop) / price : (stop - price) / price) : null);
    const stops = (input.brokerStops ?? []).filter(isNum);
    const nearestBroker = stops.length && isNum(price) ? stops.reduce((best, s) => (Math.abs(price - s) < Math.abs(price - best) ? s : best)) : null;

    return {
        version: EVALUATION_VERSION,
        evaluatedAt: input.now.toISOString(),
        source: { provider: h.provider, providerSymbol: h.providerSymbol, currency: h.currency, adjustment: h.adjustment, fetchedAt: h.fetchedAt, status: h.status, lastBarDate: h.lastBarDate, expectedLastDate: h.expectedLastDate, demo: h.demo, error: h.error },
        barsUsed: bars.length,
        price: { value: price, date: h.partial ? h.partial.d : h.lastBarDate, intraday: !!h.partial },
        close,
        sma: { 20: lastNum(s20), 50: lastNum(s50), 200: lastNum(s200) },
        ema: { 12: lastNum(e12), 26: lastNum(e26), 50: lastNum(e50) },
        rsi14: lastNum(r),
        macd: {
            macd: lastNum(m.macd), signal: lastNum(m.signal), histogram: lastNum(m.histogram),
            bullishCross: lastCrossAbove(m.macd, m.signal, dates, 10),
            bearishCross: lastCrossAbove(negate(m.macd), negate(m.signal), dates, 10),
        },
        atr14,
        atrPct: isNum(atr14) && isNum(close) ? atr14 / close : null,
        relativeVolume20: rv,
        range52w: range52,
        drawdown: { from52wHigh: range52.fromHigh, from3mHigh: high63 !== null && close !== null ? close / high63 - 1 : null },
        volatility: { hv20, hv60 },
        slopes: { sma50: slope50, sma200: slope200 },
        crosses: {
            above50: lastCrossAbove(closes, s50, dates, 10),
            above200: lastCrossAbove(closes, s200, dates, 10),
            below50: lastCrossAbove(negate(closes), negate(s50), dates, 10),
        },
        breakout: { highestClose50Prior: priorHigh50, brokeOut: priorHigh50 !== null && close !== null ? close > priorHigh50 : null },
        relativeStrength: rs,
        trend,
        levels: { supports: lv.supports, resistances: lv.resistances, tolerance: lv.tolerance, method: `swing points (k=${DEFAULT_LEVEL_PARAMS.k}) over ${DEFAULT_LEVEL_PARAMS.lookback} sessions, grouped within ${DEFAULT_LEVEL_PARAMS.atrMultiple}x ATR(14)` },
        plan: {
            entry,
            distanceToEntry: dEntry,
            inEntryRange: dEntry === null ? null : dEntry === 0,
            distanceToPlannedStop: plan ? distStop(plan.stop) : null,
            distanceToBrokerStop: distStop(nearestBroker),
            nearestBrokerStop: nearestBroker,
            plannedRewardRisk: plan ? rewardToRisk(entry, plan.stop, plan.target) : null,
            rewardRiskFromPrice: plan ? rewardToRisk(price, plan.stop, plan.target) : null,
        },
        insufficient,
        warnings,
    };
}
