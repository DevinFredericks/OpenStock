// Hypothetical outcomes of recommendations, from daily bars. Pure.
//
// Rules (documented in ROADMAP; changing them is a version bump):
// - No look-ahead: only bars dated strictly after the recommendation's date, and none after `asOf`.
// - Entry: a buying recommendation fills on the first bar whose low reaches the top of the entry range, before it
//   expires. A bar that opens at or below the range fills at the open (gap down, better price); otherwise at the
//   top of the range. Unfilled by expiry = "unfilled". No entry range = the next open.
// - Exit: the stop is hit when a bar's low reaches it; if the bar opens below the stop the exit is the open (gaps
//   make losses larger than planned). The target is hit when a bar's high reaches it; an open above the target exits
//   at the target (conservative). The entry bar may stop out but never counts a target.
// - Ambiguous bars: when one daily bar touches both stop and target, the order is unknowable from daily data. The
//   outcome is marked ambiguous and resolved conservatively as the stop.
// - Horizon: without stop or target by the end of the evaluation period, the position is closed at that bar's close
//   ("time exit"); before then it is "open" and marked to the last close.
// - Costs: slippage on each fill (fraction of price) and a percentage fee each side.
// - Corporate actions: bars are split-adjusted, so levels are divided by every split after the recommendation.
//   Dividends are not added (price return only).
// - Excursions: MFE/MAE run from the entry bar through the exit bar. Intrabar order is unknown, so the exit bar's
//   low always counts towards MAE (worst case), and MFE never exceeds the exit price on that bar.
// - Survivorship: a symbol with no data stays in the counts as "no data"; it is never dropped.

import type { Bar, SplitEvent } from '@/lib/market-history/types';

export const OUTCOME_RULES_VERSION = 'outcomes-1';
export const MIN_SAMPLE = 30;

export type OutcomeStatus = 'pending' | 'unfilled' | 'open' | 'stopped' | 'target' | 'time_exit' | 'no_data';

export type OutcomeInput = {
    createdDate: string; // YYYY-MM-DD (exchange date of publication)
    expiresDate: string; // entry window ends (inclusive)
    entryHigh: number | null;
    entryLow: number | null;
    stop: number | null; // for stop_loss
    riskMethod: 'stop_loss' | 'position_size_only' | 'thesis_review' | 'none';
    assumedDrawdown: number | null;
    target: number | null;
    horizonBars: number; // evaluation period after entry, in sessions
    bars: Bar[];
    splits: SplitEvent[];
    benchmark: Bar[] | null;
    asOf: string; // last date that may be used
    costs: { slippagePct: number; feePct: number };
};

export type Outcome = {
    status: OutcomeStatus;
    ambiguous: boolean;
    entryDate: string | null;
    entryPrice: number | null; // incl. slippage
    exitDate: string | null;
    exitPrice: number | null; // incl. slippage; mark price when open
    returnPct: number | null; // net of costs
    rMultiple: number | null;
    mfePct: number | null; // maximum favourable excursion after entry
    maePct: number | null; // maximum adverse excursion after entry
    benchmarkPct: number | null;
    relativePct: number | null;
    splitFactor: number;
    barsHeld: number;
    notes: string[];
};

const empty = (status: OutcomeStatus, notes: string[] = [], splitFactor = 1): Outcome => ({ status, ambiguous: false, entryDate: null, entryPrice: null, exitDate: null, exitPrice: null, returnPct: null, rMultiple: null, mfePct: null, maePct: null, benchmarkPct: null, relativePct: null, splitFactor, barsHeld: 0, notes });

export function evaluateOutcome(i: OutcomeInput): Outcome {
    const after = i.bars.filter((b) => b.d > i.createdDate && b.d <= i.asOf);
    const factor = i.splits.filter((s) => s.d > i.createdDate && s.d <= i.asOf).reduce((a, s) => a * s.ratio, 1);
    const adj = (x: number | null) => (x === null ? null : x / factor);
    const notes: string[] = factor !== 1 ? [`Levels adjusted for splits after the recommendation (÷${factor})`] : [];
    if (!i.bars.length) return empty('no_data', ['No price data (delisted, renamed or unsupported)'], factor);
    if (!after.length) return empty('pending', notes, factor);
    const top = adj(i.entryHigh ?? i.entryLow);
    const target = adj(i.target);
    const slip = i.costs.slippagePct;

    // Entry
    let k = -1;
    let fill = 0;
    for (let j = 0; j < after.length; j++) {
        const b = after[j];
        if (b.d > i.expiresDate) break;
        if (top === null) { k = j; fill = b.o; break; }
        if (b.l <= top) { k = j; fill = b.o <= top ? b.o : top; break; }
    }
    if (k < 0) return { ...empty(after.some((b) => b.d > i.expiresDate) ? 'unfilled' : 'pending', [...notes, after.some((b) => b.d > i.expiresDate) ? 'Entry range not reached before expiry' : 'Entry window still open'], factor) };
    const entryPrice = fill * (1 + slip);
    const riskStop = i.riskMethod === 'stop_loss' ? adj(i.stop) : i.riskMethod === 'thesis_review' && i.assumedDrawdown !== null ? entryPrice * (1 - i.assumedDrawdown) : i.riskMethod === 'position_size_only' ? 0 : null;
    const stop = i.riskMethod === 'stop_loss' ? adj(i.stop) : null; // only a real stop exits the position

    let exitIdx = -1;
    let exitRaw = 0;
    let status: OutcomeStatus = 'open';
    let ambiguous = false;
    let hi = fill, lo = fill;
    const last = Math.min(after.length - 1, k + i.horizonBars);
    for (let j = k; j <= last; j++) {
        const b = after[j];
        const stopHit = stop !== null && b.l <= stop;
        const targetHit = j > k && target !== null && b.h >= target;
        if (stopHit && targetHit) { ambiguous = true; status = 'stopped'; exitRaw = b.o <= stop! ? b.o : stop!; exitIdx = j; lo = Math.min(lo, b.l); break; }
        if (stopHit) { status = 'stopped'; exitRaw = b.o <= stop! && j > k ? b.o : stop!; exitIdx = j; lo = Math.min(lo, b.l); if (j === k) ambiguous = true; break; }
        if (targetHit) { status = 'target'; exitRaw = target!; exitIdx = j; hi = Math.max(hi, target!); lo = Math.min(lo, b.l); break; }
        hi = Math.max(hi, b.h);
        lo = Math.min(lo, b.l);
    }
    if (exitIdx < 0) {
        const horizonDone = after.length - 1 >= k + i.horizonBars;
        exitIdx = last;
        exitRaw = after[last].c;
        status = horizonDone ? 'time_exit' : 'open';
    }
    if (ambiguous) notes.push(status === 'stopped' && exitIdx === k ? 'Entry and stop on the same bar: order unknown, treated as stopped (conservative)' : 'Stop and target touched on the same bar: order unknown, treated as stopped (conservative)');
    const exitPrice = status === 'open' ? exitRaw : exitRaw * (1 - slip);
    const fees = i.costs.feePct * 2;
    const returnPct = exitPrice / entryPrice - 1 - fees;
    const rMultiple = riskStop !== null && entryPrice > riskStop ? (exitPrice - entryPrice - fees * entryPrice) / (entryPrice - riskStop) : null;
    let benchmarkPct: number | null = null;
    if (i.benchmark?.length) {
        const at = (d: string) => { let v: Bar | null = null; for (const b of i.benchmark!) { if (b.d <= d) v = b; else break; } return v; };
        const b0 = at(after[k].d), b1 = at(after[exitIdx].d);
        if (b0 && b1) benchmarkPct = b1.c / b0.c - 1;
    }
    return {
        status, ambiguous, entryDate: after[k].d, entryPrice, exitDate: status === 'open' ? null : after[exitIdx].d, exitPrice, returnPct, rMultiple,
        mfePct: hi / fill - 1, maePct: lo / fill - 1, benchmarkPct, relativePct: benchmarkPct !== null ? returnPct - benchmarkPct : null, splitFactor: factor, barsHeld: exitIdx - k, notes,
    };
}

export type OutcomeStats = {
    total: number;
    byStatus: Record<OutcomeStatus, number>;
    resolved: number; // stopped, target or time exit
    ambiguous: number;
    winRate: number | null;
    avgWinR: number | null;
    avgLossR: number | null;
    expectancyR: number | null;
    avgReturnPct: number | null;
    avgRelativePct: number | null;
    avgMfePct: number | null;
    avgMaePct: number | null;
    sampleWarning: string | null;
};

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function aggregate(outcomes: Outcome[]): OutcomeStats {
    const byStatus = { pending: 0, unfilled: 0, open: 0, stopped: 0, target: 0, time_exit: 0, no_data: 0 } as Record<OutcomeStatus, number>;
    for (const o of outcomes) byStatus[o.status]++;
    const resolved = outcomes.filter((o) => o.status === 'stopped' || o.status === 'target' || o.status === 'time_exit');
    const rs = resolved.map((o) => o.rMultiple).filter((x): x is number => x !== null);
    const wins = resolved.filter((o) => (o.returnPct ?? 0) > 0);
    return {
        total: outcomes.length, byStatus, resolved: resolved.length, ambiguous: outcomes.filter((o) => o.ambiguous).length,
        winRate: resolved.length ? wins.length / resolved.length : null,
        avgWinR: mean(rs.filter((r) => r > 0)), avgLossR: mean(rs.filter((r) => r <= 0)), expectancyR: mean(rs),
        avgReturnPct: mean(resolved.map((o) => o.returnPct!).filter((x) => x !== null)),
        avgRelativePct: mean(resolved.map((o) => o.relativePct).filter((x): x is number => x !== null)),
        avgMfePct: mean(outcomes.map((o) => o.mfePct).filter((x): x is number => x !== null)),
        avgMaePct: mean(outcomes.map((o) => o.maePct).filter((x): x is number => x !== null)),
        sampleWarning: resolved.length < MIN_SAMPLE ? `${resolved.length} resolved outcome(s): too few to draw conclusions (fewer than ${MIN_SAMPLE}). Figures are descriptive only; no statistical significance is claimed.` : null,
    };
}
