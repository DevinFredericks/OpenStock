// Opportunity screeners over a technical evaluation. Pure and configurable.
//
// A screener is a rule that either triggers (with a strength 0..1 and a plain-language explanation), does not
// trigger, or cannot be evaluated because data it needs is missing (listed, never assumed). The score is a
// ranking heuristic: 100 x sum(weight x strength) / sum(weight) over the rules that could be evaluated. It is not
// a probability of success, and technical signals say nothing about fundamental value or an investment edge.
// No score is given when the core data (fresh history with SMA 200, RSI and a price) is missing.

import type { TechnicalEvaluation, TrendLabel } from '@/lib/analysis/evaluate';

export const SCREEN_IDS = [
    'approaching_entry', 'oversold', 'drawdown', 'trend_reversal', 'ma_recovery', 'rs_improvement', 'breakout', 'attractive_rr', 'holding_risk',
] as const;
export type ScreenId = (typeof SCREEN_IDS)[number];

export const SCREEN_LABELS: Record<ScreenId, string> = {
    approaching_entry: 'Approaching planned entry',
    oversold: 'Oversold (RSI)',
    drawdown: 'Significant drawdown',
    trend_reversal: 'Potential trend reversal',
    ma_recovery: 'Moving-average recovery',
    rs_improvement: 'Relative strength improving',
    breakout: 'Breakout candidate',
    attractive_rr: 'Attractive planned reward-to-risk',
    holding_risk: 'Holding needs risk review',
};

export type ScreenThresholds = {
    nearEntryPct: number; // within this fraction above the entry range (0.05 = 5%)
    rsiOversold: number;
    drawdownPct: number; // from the 52-week high (0.2 = 20% below)
    crossWindow: number; // sessions in which a cross still counts as recent
    minBarsBelowBeforeRecovery: number;
    rsImprovementPts: number; // 3-month relative return improvement over a month (0.03 = 3 points)
    breakoutRelVolume: number;
    minRewardRisk: number;
    nearStopPct: number; // holdings: within this fraction of a stop
    holdingDrawdownPct: number; // holdings: below cost by this fraction
};

export type ScreeningConfig = {
    thresholds: ScreenThresholds;
    weights: Record<ScreenId, number>; // 0 disables a screener
};

export const DEFAULT_SCREENING: ScreeningConfig = {
    thresholds: {
        nearEntryPct: 0.05, rsiOversold: 30, drawdownPct: 0.2, crossWindow: 10, minBarsBelowBeforeRecovery: 10,
        rsImprovementPts: 0.03, breakoutRelVolume: 1.5, minRewardRisk: 3, nearStopPct: 0.03, holdingDrawdownPct: 0.15,
    },
    weights: { approaching_entry: 3, oversold: 1, drawdown: 1, trend_reversal: 1, ma_recovery: 1.5, rs_improvement: 1.5, breakout: 1.5, attractive_rr: 2, holding_risk: 3 },
};

export type ScreenContext = {
    isHolding: boolean;
    planStatus: string | null; // idea | watching | ready | active | closed | invalidated
    position: { quantity: number; avgCost: number } | null;
    hasBrokerStop: boolean;
    hasPlannedStop: boolean;
    allowedTrends?: TrendLabel[] | null; // from a strategy profile
    maxAnnualVolatility?: number | null; // from a strategy profile
};

export type ScreenHit = { id: ScreenId; label: string; strength: number; detail: string };
export type ScreenResult = {
    hits: ScreenHit[];
    notEvaluated: { id: ScreenId; reason: string }[];
    score: number | null; // null = not ranked
    rankable: boolean;
    notRankedReason: string | null;
    profileFit: { ok: boolean; reasons: string[] };
};

const pct = (x: number, dp = 1) => `${(x * 100).toFixed(dp)}%`;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const OPEN_PLAN = new Set(['idea', 'watching', 'ready']);

type Outcome = { hit: ScreenHit } | { miss: true } | { missing: string };

function rule(id: ScreenId, e: TechnicalEvaluation, ctx: ScreenContext, t: ScreenThresholds): Outcome {
    const hit = (strength: number, detail: string): Outcome => ({ hit: { id, label: SCREEN_LABELS[id], strength: clamp01(strength), detail } });
    switch (id) {
        case 'approaching_entry': {
            if (!ctx.planStatus || !OPEN_PLAN.has(ctx.planStatus)) return { missing: 'no open investment plan (idea, watching or ready)' };
            const d = e.plan.distanceToEntry;
            if (d === null) return { missing: 'plan has no entry range, or no price' };
            if (d === 0) return hit(1, 'price is inside the planned entry range');
            if (d > 0 && d <= t.nearEntryPct) return hit(1 - d / t.nearEntryPct, `price ${pct(d)} above the planned entry range (threshold ${pct(t.nearEntryPct, 0)})`);
            return { miss: true };
        }
        case 'oversold': {
            if (!isNum(e.rsi14)) return { missing: 'RSI 14 needs 15 sessions' };
            return e.rsi14 <= t.rsiOversold ? hit((t.rsiOversold - e.rsi14) / 15 + 0.3, `RSI(14) ${e.rsi14.toFixed(1)} ≤ ${t.rsiOversold}`) : { miss: true };
        }
        case 'drawdown': {
            const dd = e.range52w.fromHigh;
            if (!isNum(dd)) return { missing: 'needs a full 52-week history' };
            return -dd >= t.drawdownPct ? hit(-dd / 0.5, `${pct(-dd)} below the 52-week high (threshold ${pct(t.drawdownPct, 0)})`) : { miss: true };
        }
        case 'trend_reversal': {
            if (!isNum(e.macd.signal) || !isNum(e.sma[200])) return { missing: 'needs MACD signal and SMA 200' };
            const x = e.macd.bullishCross;
            const weak = e.trend.label === 'downtrend' || e.trend.label === 'strong_downtrend' || (isNum(e.close) && e.close < e.sma[200]);
            if (x && x.barsAgo <= t.crossWindow && weak) return hit(1 - x.barsAgo / (t.crossWindow + 1), `MACD crossed above its signal ${x.barsAgo === 0 ? 'in the latest session' : `${x.barsAgo} session(s) ago`} (${x.date}) while the price is below SMA 200 / in a downtrend`);
            return { miss: true };
        }
        case 'ma_recovery': {
            if (!isNum(e.sma[50])) return { missing: 'needs SMA 50' };
            const c200 = e.crosses.above200, c50 = e.crosses.above50;
            if (c200 && c200.barsAgo <= t.crossWindow && c200.barsBelowBefore >= t.minBarsBelowBeforeRecovery) return hit(1, `closed back above SMA 200 on ${c200.date} after ${c200.barsBelowBefore} sessions below`);
            if (c50 && c50.barsAgo <= t.crossWindow && c50.barsBelowBefore >= t.minBarsBelowBeforeRecovery) return hit(0.7, `closed back above SMA 50 on ${c50.date} after ${c50.barsBelowBefore} sessions below`);
            return { miss: true };
        }
        case 'rs_improvement': {
            const rs = e.relativeStrength;
            if (!rs || !isNum(rs.r63Change21) || !isNum(rs.lineChange21)) return { missing: 'needs 85 sessions shared with the benchmark' };
            return rs.r63Change21 >= t.rsImprovementPts && rs.lineChange21 > 0
                ? hit(rs.r63Change21 / 0.1, `3-month return vs ${rs.benchmark} improved by ${pct(rs.r63Change21)} points over the last month`)
                : { miss: true };
        }
        case 'breakout': {
            if (e.breakout.brokeOut === null) return { missing: 'needs 51 sessions' };
            if (!e.breakout.brokeOut) return { miss: true };
            if (!isNum(e.relativeVolume20)) return { missing: 'close above the prior 50-session high, but volume is unavailable to confirm' };
            return e.relativeVolume20 >= t.breakoutRelVolume
                ? hit(e.relativeVolume20 / 3, `close ${e.close} above the prior 50-session closing high ${e.breakout.highestClose50Prior} on ${e.relativeVolume20.toFixed(1)}x average volume`)
                : { miss: true };
        }
        case 'attractive_rr': {
            if (!ctx.planStatus || ctx.planStatus === 'closed' || ctx.planStatus === 'invalidated') return { missing: 'no open investment plan' };
            const rr = ctx.isHolding ? e.plan.plannedRewardRisk : e.plan.rewardRiskFromPrice ?? e.plan.plannedRewardRisk;
            if (!isNum(rr)) return { missing: 'plan needs entry, stop and target' };
            return rr >= t.minRewardRisk ? hit(rr / (2 * t.minRewardRisk), `planned reward-to-risk ${rr.toFixed(2)} ≥ ${t.minRewardRisk}${ctx.isHolding ? '' : ' (from the latest price)'}`) : { miss: true };
        }
        case 'holding_risk': {
            if (!ctx.isHolding) return { miss: true };
            const reasons: string[] = [];
            if (!ctx.hasBrokerStop && !ctx.hasPlannedStop) reasons.push('no broker stop and no planned stop');
            const ds = [e.plan.distanceToBrokerStop, e.plan.distanceToPlannedStop].filter(isNum);
            if (ds.some((d) => d <= t.nearStopPct)) reasons.push(`within ${pct(t.nearStopPct, 0)} of a stop`);
            if (e.trend.label === 'downtrend' || e.trend.label === 'strong_downtrend') reasons.push(`trend: ${e.trend.label.replace('_', ' ')}`);
            const pos = ctx.position;
            if (pos && isNum(e.price.value) && pos.avgCost > 0) {
                const fromCost = pos.quantity > 0 ? e.price.value / pos.avgCost - 1 : pos.avgCost / e.price.value - 1;
                if (fromCost <= -t.holdingDrawdownPct) reasons.push(`${pct(-fromCost)} below cost`);
            }
            return reasons.length ? hit(reasons.length / 3, reasons.join('; ')) : { miss: true };
        }
    }
}

export function runScreens(e: TechnicalEvaluation, ctx: ScreenContext, cfg: ScreeningConfig = DEFAULT_SCREENING): ScreenResult {
    const hits: ScreenHit[] = [];
    const notEvaluated: ScreenResult['notEvaluated'] = [];
    let num = 0;
    let den = 0;
    for (const id of SCREEN_IDS) {
        const w = cfg.weights[id] ?? 0;
        if (w <= 0) continue;
        if (id === 'holding_risk' && !ctx.isHolding) continue;
        if ((id === 'approaching_entry' || id === 'attractive_rr') && !ctx.planStatus) continue; // not applicable without a plan
        const o = rule(id, e, ctx, cfg.thresholds);
        if ('missing' in o) { notEvaluated.push({ id, reason: o.missing }); continue; }
        den += w;
        if ('hit' in o) { hits.push(o.hit); num += w * o.hit.strength; }
    }

    const coreMissing: string[] = [];
    if (e.source.status === 'unavailable') coreMissing.push('no price history');
    else if (e.source.status === 'stale') coreMissing.push(`history is stale (last bar ${e.source.lastBarDate})`);
    if (!isNum(e.sma[200])) coreMissing.push('fewer than 200 completed sessions');
    if (!isNum(e.rsi14)) coreMissing.push('no RSI');
    if (!isNum(e.price.value)) coreMissing.push('no price');
    const rankable = coreMissing.length === 0 && den > 0;

    const fit: string[] = [];
    if (ctx.allowedTrends?.length && e.trend.label !== 'insufficient_data' && !ctx.allowedTrends.includes(e.trend.label)) fit.push(`trend "${e.trend.label.replace('_', ' ')}" is outside the profile's allowed trends`);
    if (isNum(ctx.maxAnnualVolatility) && isNum(e.volatility.hv60) && e.volatility.hv60 > ctx.maxAnnualVolatility) fit.push(`60-day volatility ${pct(e.volatility.hv60, 0)} above the profile's ${pct(ctx.maxAnnualVolatility, 0)}`);

    return {
        hits: hits.sort((a, b) => b.strength - a.strength),
        notEvaluated,
        score: rankable ? Math.round((100 * num) / den) : null,
        rankable,
        notRankedReason: rankable ? null : (coreMissing.length ? coreMissing.join('; ') : 'no screener could be evaluated'),
        profileFit: { ok: fit.length === 0, reasons: fit },
    };
}

// Merge a partial override (from a strategy profile or the user's settings) onto a config.
export function mergeScreening(base: ScreeningConfig, over?: { thresholds?: Partial<ScreenThresholds>; weights?: Partial<Record<ScreenId, number>> } | null): ScreeningConfig {
    if (!over) return base;
    const clean = <T extends object>(o: T | undefined) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)));
    return { thresholds: { ...base.thresholds, ...clean(over.thresholds) }, weights: { ...base.weights, ...clean(over.weights) } as Record<ScreenId, number> };
}
