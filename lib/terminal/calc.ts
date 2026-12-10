// Deterministic portfolio and risk maths. No I/O and no clock: every input is passed in, so each function is
// unit-tested in __tests__/terminal-calc.test.ts. Amounts are plain numbers in one currency unless a function
// says otherwise. Functions return null instead of guessing when an input is missing or invalid.

import type { Direction } from '@/lib/terminal/types';

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export const directionOf = (quantity: number): Direction => (quantity < 0 ? 'short' : 'long');

// ---- Positions ----

// What was paid for an open position, fees included. Shorts have a negative quantity and a negative basis.
export function costBasis(quantity: number, avgCost: number, multiplier = 1, fees = 0): number {
    return quantity * avgCost * multiplier + fees;
}

export function marketValue(quantity: number, price: number | null, multiplier = 1): number | null {
    if (!isNum(price)) return null;
    return quantity * price * multiplier;
}

// Works for longs and shorts: (price - avgCost) * quantity is negative for a short when the price rises.
export function unrealizedPnl(quantity: number, avgCost: number, price: number | null, multiplier = 1, fees = 0): number | null {
    if (!isNum(price)) return null;
    return (price - avgCost) * quantity * multiplier - fees;
}

export function realizedPnl(quantity: number, avgCost: number, exitPrice: number, multiplier = 1, fees = 0): number {
    return (exitPrice - avgCost) * quantity * multiplier - fees;
}

// P&L as a fraction of the absolute cost basis, e.g. 0.12 for +12%.
export function returnFraction(pnl: number | null, basis: number): number | null {
    if (!isNum(pnl) || basis === 0) return null;
    return pnl / Math.abs(basis);
}

// ---- Plans ----

// Reward-to-risk for a planned trade. Direction comes from where the stop sits: below entry = long, above = short.
// Null when any level is missing, the stop equals the entry, or the target is on the losing side.
export function rewardToRisk(entry: number | null | undefined, stop: number | null | undefined, target: number | null | undefined): number | null {
    if (!isNum(entry) || !isNum(stop) || !isNum(target)) return null;
    const risk = Math.abs(entry - stop);
    if (risk === 0) return null;
    const long = stop < entry;
    const reward = long ? target - entry : entry - target;
    if (reward <= 0) return null;
    return reward / risk;
}

// The entry used for maths when a plan has a range: the midpoint, or whichever single bound is set.
export function plannedEntry(entryLow: number | null | undefined, entryHigh: number | null | undefined): number | null {
    const lo = isNum(entryLow) ? entryLow : null;
    const hi = isNum(entryHigh) ? entryHigh : null;
    if (lo !== null && hi !== null) return (Math.min(lo, hi) + Math.max(lo, hi)) / 2;
    return lo ?? hi;
}

// How far the price must move to reach the planned entry range, as a fraction of the price.
// 0 inside the range; positive when the price is above the range (it must fall), negative when below (it must rise).
export function distanceToEntry(price: number | null, entryLow: number | null | undefined, entryHigh: number | null | undefined): number | null {
    if (!isNum(price) || price <= 0) return null;
    const lo = isNum(entryLow) ? entryLow : isNum(entryHigh) ? entryHigh : null;
    const hi = isNum(entryHigh) ? entryHigh : lo;
    if (lo === null || hi === null) return null;
    const [low, high] = [Math.min(lo, hi), Math.max(lo, hi)];
    if (price >= low && price <= high) return 0;
    return price > high ? (price - high) / price : (price - low) / price;
}

// Units to buy so that hitting the stop loses at most riskBudget. Rounded down to whole units (or lots).
export function positionSizeForRisk(riskBudget: number, entry: number, stop: number, multiplier = 1, lotSize = 1): number | null {
    if (!isNum(riskBudget) || riskBudget <= 0 || !isNum(entry) || !isNum(stop)) return null;
    const perUnit = Math.abs(entry - stop) * multiplier;
    if (perUnit === 0) return null;
    return Math.floor(riskBudget / perUnit / lotSize) * lotSize;
}

// ---- Risk to stops ----

export type StopRisk = {
    // Loss from the reference price to the stop; 0 when the stop already locks in a gain over that price.
    riskFromPrice: number;
    // Loss from the average cost to the stop; negative means the stop locks in profit.
    riskFromCost: number;
    // True when the price is already through the stop (long: at or below it; short: at or above it).
    breached: boolean;
};

// Planned risk if the stop is hit. `price` is the current price; pass null to measure from cost only.
export function plannedStopRisk(quantity: number, avgCost: number, stop: number | null | undefined, price: number | null, multiplier = 1): StopRisk | null {
    if (!isNum(stop) || quantity === 0) return null;
    const long = quantity > 0;
    const units = Math.abs(quantity) * multiplier;
    const lossPerUnit = (from: number) => (long ? from - stop : stop - from);
    const ref = isNum(price) ? price : avgCost;
    return {
        riskFromPrice: Math.max(0, lossPerUnit(ref) * units),
        riskFromCost: lossPerUnit(avgCost) * units,
        breached: isNum(price) ? (long ? price <= stop : price >= stop) : false,
    };
}

// Distance from the price to the stop as a fraction of the price; negative once breached.
export function distanceToStop(price: number | null, stop: number | null | undefined, direction: Direction): number | null {
    if (!isNum(price) || price <= 0 || !isNum(stop)) return null;
    return direction === 'long' ? (price - stop) / price : (stop - price) / price;
}

// ---- FX and allocation ----

// Converts an amount with a rate quoted as 1 unit of `from` = rate units of base. Null rate stays null.
export function convert(amount: number | null, rate: number | null): number | null {
    if (!isNum(amount) || !isNum(rate) || rate <= 0) return null;
    return amount * rate;
}

export type AllocationSlice = { key: string; value: number; weight: number };

// Weights by absolute value, so shorts count toward gross exposure. Largest first.
export function allocation(items: { key: string; value: number }[]): AllocationSlice[] {
    const totals = new Map<string, number>();
    for (const { key, value } of items) if (isNum(value)) totals.set(key, (totals.get(key) ?? 0) + value);
    const gross = [...totals.values()].reduce((sum, v) => sum + Math.abs(v), 0);
    return [...totals.entries()]
        .map(([key, value]) => ({ key, value, weight: gross === 0 ? 0 : Math.abs(value) / gross }))
        .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
}

export type Exposure = { long: number; short: number; gross: number; net: number; netOfEquity: number | null; grossOfEquity: number | null };

export function exposure(marketValues: number[], equity: number | null): Exposure {
    let long = 0;
    let short = 0;
    for (const v of marketValues) {
        if (!isNum(v)) continue;
        if (v >= 0) long += v;
        else short += -v;
    }
    const valid = isNum(equity) && equity > 0;
    return {
        long,
        short,
        gross: long + short,
        net: long - short,
        netOfEquity: valid ? (long - short) / equity : null,
        grossOfEquity: valid ? (long + short) / equity : null,
    };
}

// ---- Portfolio summary ----

// One open position, already converted to the base currency. Null values mean "unknown", never zero.
export type ValuedPosition = {
    id: string;
    costBasisBase: number | null;
    marketValueBase: number | null;
    unrealizedPnlBase: number | null;
    stopRiskBase: number | null;
};

export type PortfolioSummary = {
    cashBase: number;
    investedBase: number;      // gross cost basis (shorts counted by size) of the positions that could be converted
    marketValueBase: number;   // market value of the positions that could be priced and converted
    totalValueBase: number;    // cash + market value
    unrealizedPnlBase: number;
    realizedPnlBase: number;
    plannedRiskBase: number;
    // Positions left out of a total, so the UI can say the total is partial
    unpriced: string[];
    unconverted: string[];
    withoutStop: string[];
};

export function summarizePortfolio(
    positions: ValuedPosition[],
    cashBase: { amount: number | null; currency: string }[],
    realizedBase: (number | null)[],
): PortfolioSummary & { unconvertedCash: string[] } {
    const sum = (xs: (number | null)[]) => xs.reduce<number>((acc, x) => (isNum(x) ? acc + x : acc), 0);
    const marketValueBase = sum(positions.map((p) => p.marketValueBase));
    const cash = sum(cashBase.map((c) => c.amount));
    return {
        cashBase: cash,
        investedBase: sum(positions.map((p) => (p.costBasisBase === null ? null : Math.abs(p.costBasisBase)))),
        marketValueBase,
        totalValueBase: cash + marketValueBase,
        unrealizedPnlBase: sum(positions.map((p) => p.unrealizedPnlBase)),
        realizedPnlBase: sum(realizedBase),
        plannedRiskBase: sum(positions.map((p) => p.stopRiskBase)),
        unpriced: positions.filter((p) => p.costBasisBase !== null && p.marketValueBase === null).map((p) => p.id),
        unconverted: positions.filter((p) => p.costBasisBase === null).map((p) => p.id),
        withoutStop: positions.filter((p) => p.stopRiskBase === null).map((p) => p.id),
        unconvertedCash: cashBase.filter((c) => !isNum(c.amount)).map((c) => c.currency),
    };
}

// ---- Attention rules ----

export type AttentionReason = 'stop_breached' | 'near_stop' | 'target_reached' | 'no_stop' | 'price_unavailable' | 'price_stale';

export type AttentionInput = {
    quantity: number;
    price: number | null;
    priceStatus: 'realtime' | 'delayed' | 'stale' | 'unavailable';
    plannedStop?: number | null;
    plannedTarget?: number | null;
};

// Why an open position needs a look, most urgent first. nearStopFraction: 0.03 flags within 3% of the stop.
export function attentionReasons(p: AttentionInput, nearStopFraction = 0.03): AttentionReason[] {
    const reasons: AttentionReason[] = [];
    const direction = directionOf(p.quantity);
    if (p.priceStatus === 'unavailable' || !isNum(p.price)) reasons.push('price_unavailable');
    else if (p.priceStatus === 'stale') reasons.push('price_stale');

    if (!isNum(p.plannedStop)) reasons.push('no_stop');
    else if (isNum(p.price)) {
        const d = distanceToStop(p.price, p.plannedStop, direction);
        if (d !== null && d <= 0) reasons.unshift('stop_breached');
        else if (d !== null && d <= nearStopFraction) reasons.unshift('near_stop');
    }

    if (isNum(p.plannedTarget) && isNum(p.price)) {
        const hit = direction === 'long' ? p.price >= p.plannedTarget : p.price <= p.plannedTarget;
        if (hit) reasons.push('target_reached');
    }
    return reasons;
}

export const ATTENTION_LABELS: Record<AttentionReason, string> = {
    stop_breached: 'Price through planned stop',
    near_stop: 'Near planned stop',
    target_reached: 'Planned target reached',
    no_stop: 'No planned stop',
    price_unavailable: 'No price available',
    price_stale: 'Price is stale',
};
