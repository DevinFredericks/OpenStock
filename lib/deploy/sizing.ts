// Position sizing. Pure and deterministic. Illustrative only: nothing here places or changes an order.
//
// Risk at the stop is an ESTIMATE of the loss if the stop fills near its price: prices can gap through a stop
// and stop-limit orders may not fill, so it is not a guaranteed maximum loss.
//
// Per unit (instrument currency):
//   risk/unit    = (|entry - stop| + slippage x (entry + stop)) x multiplier   -- both fills assumed adverse
//   cost/unit    = entry x (1 + slippage) x multiplier                         -- long; shorts show notional
//   fees(q)      = max(minFee, q x feePerUnit + q x entry x multiplier x feePct) per order, x2 for entry and exit
// Everything is converted to the mandate's base currency with `fxToBase` (1 instrument unit in base).
// Quantity limits: risk budget, allocation room (max position less existing exposure), deployable capital.
// The illustrative size is the smallest of those, rounded down to the quantity increment.

export const SIZEABLE_TYPES = ['stock', 'etf', 'fund', 'crypto'] as const;

export type SizingInput = {
    assetType: string;
    direction: 'long' | 'short';
    entry: number;
    stop: number;
    target: number | null;
    multiplier: number; // 1 for shares
    increment: number; // quantity step: 1 share, or 0.0001 for crypto
    fxToBase: number | null; // null = no FX rate: refused rather than assumed 1:1
    riskBudgetBase: number;
    maxPositionBase: number | null; // null = no allocation limit
    existingExposureBase: number; // already held in this instrument within the mandate
    availableCapitalBase: number | null; // deployable now; null = not limited by capital (e.g. no mandate)
    feePerUnit: number; // instrument currency
    feePct: number; // fraction of notional
    minFee: number; // instrument currency, per order
    slippagePct: number; // fraction of price, per fill
    minRewardRisk: number | null;
};

export type SizingResult =
    | { supported: false; reason: string }
    | {
        supported: true;
        quantity: number; // illustrative size
        byRisk: number | null;
        byAllocation: number | null;
        byCapital: number | null;
        binding: 'risk' | 'allocation' | 'capital' | null;
        capitalRequiredBase: number; // long: cash needed incl. entry fees; short: notional (margin rules vary)
        riskAtStopBase: number; // estimated, incl. slippage and both fees
        rewardBase: number | null; // at the target, net of slippage and fees
        rewardRisk: number | null; // gross: |target - entry| / |entry - stop|
        rewardRiskNet: number | null; // after slippage and fees, at this quantity
        perUnitRiskBase: number;
        violations: string[];
        notes: string[];
    };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// Largest multiple of `step` not above x, robust to float noise (0.3/0.1 = 2.9999999999999996)
export function floorTo(x: number, step: number): number {
    if (!(x > 0) || !(step > 0)) return 0;
    const n = Math.floor(x / step + 1e-9);
    const decimals = Math.max(0, -Math.floor(Math.log10(step)));
    return Number((n * step).toFixed(Math.min(decimals, 10)));
}

export function sizePosition(i: SizingInput): SizingResult {
    if (!(SIZEABLE_TYPES as readonly string[]).includes(i.assetType)) {
        return { supported: false, reason: `Sizing for ${i.assetType} instruments is not supported: options, futures and bonds need instrument-specific models (margin, delta, accrued interest) that are not implemented` };
    }
    if (!isNum(i.fxToBase) || i.fxToBase <= 0) return { supported: false, reason: 'No exchange rate to the mandate currency: sizing refused rather than assuming 1:1' };
    if (!(i.entry > 0) || !(i.stop > 0)) return { supported: false, reason: 'Entry and stop must be positive prices' };
    if (!(i.multiplier > 0) || !(i.increment > 0)) return { supported: false, reason: 'Multiplier and quantity increment must be positive' };
    const long = i.direction === 'long';
    const violations: string[] = [];
    const notes: string[] = ['Risk at the stop is an estimate, not a guaranteed maximum loss: prices can gap through stops and stop-limit orders may not fill.'];
    if (long ? i.stop >= i.entry : i.stop <= i.entry) {
        return { supported: false, reason: long ? 'For a long position the stop must be below the entry' : 'For a short position the stop must be above the entry' };
    }
    if (i.target !== null && (long ? i.target <= i.entry : i.target >= i.entry)) violations.push(long ? 'Target is not above the entry' : 'Target is not below the entry');

    const fx = i.fxToBase;
    const s = Math.max(0, i.slippagePct);
    const perUnitRisk = (Math.abs(i.entry - i.stop) + s * (i.entry + i.stop)) * i.multiplier; // instrument ccy
    const perUnitCost = i.entry * (1 + s) * i.multiplier;
    const orderFee = (q: number, px: number) => (q > 0 ? Math.max(i.minFee, q * i.feePerUnit + q * px * i.multiplier * i.feePct) : 0);
    const riskFor = (q: number) => (q * perUnitRisk + orderFee(q, i.entry) + orderFee(q, i.stop)) * fx;
    const costFor = (q: number) => (q * perUnitCost + orderFee(q, i.entry)) * fx;

    // Largest q on the increment grid with f(q) <= limit, f increasing in q
    const solve = (limit: number, f: (q: number) => number, perUnit: number): number => {
        if (!(limit > 0)) return 0;
        let q = floorTo(limit / perUnit, i.increment);
        for (let k = 0; k < 10_000 && q > 0 && f(q) > limit + 1e-9; k++) q = floorTo(q - i.increment, i.increment);
        return Math.max(0, q);
    };
    const byRisk = solve(i.riskBudgetBase, riskFor, perUnitRisk * fx);
    const room = i.maxPositionBase === null ? null : i.maxPositionBase - i.existingExposureBase;
    const byAllocation = room === null ? null : solve(room, costFor, perUnitCost * fx);
    const byCapital = i.availableCapitalBase === null ? null : solve(i.availableCapitalBase, costFor, perUnitCost * fx);

    type Limit = 'risk' | 'allocation' | 'capital';
    const candidates: [Limit, number | null][] = [['risk', byRisk], ['allocation', byAllocation], ['capital', byCapital]];
    let quantity = byRisk;
    let binding: Limit = 'risk';
    for (const [k, q] of candidates) if (q !== null && q < quantity) { quantity = q; binding = k; }

    if (byRisk <= 0) violations.push('The risk budget is smaller than the estimated risk of one unit (incl. fees and slippage)');
    if (room !== null && room <= 0) violations.push('No allocation room left: existing exposure already at or above the maximum position');
    else if (byAllocation === 0) violations.push('Allocation room is smaller than one unit');
    if (i.availableCapitalBase !== null && i.availableCapitalBase <= 0) violations.push('No deployable capital left in the mandate');
    else if (byCapital === 0) violations.push('Deployable capital is smaller than one unit');

    const rewardRisk = i.target !== null ? Math.abs(i.target - i.entry) / Math.abs(i.entry - i.stop) : null;
    const rewardBase = i.target !== null && quantity > 0
        ? (quantity * (Math.abs(i.target - i.entry) - s * (i.entry + i.target)) * i.multiplier - orderFee(quantity, i.entry) - orderFee(quantity, i.target)) * fx
        : null;
    const riskAtStopBase = riskFor(quantity);
    const rewardRiskNet = rewardBase !== null && riskAtStopBase > 0 ? rewardBase / riskAtStopBase : null;
    if (i.minRewardRisk !== null && rewardRisk !== null && rewardRisk < i.minRewardRisk) violations.push(`Reward-to-risk ${rewardRisk.toFixed(2)} is below the minimum ${i.minRewardRisk}`);
    if (!long) notes.push('Short: capital shown is the notional; actual margin requirements depend on the broker and the instrument.');
    if (i.target === null) notes.push('No target: reward and reward-to-risk cannot be computed.');

    return {
        supported: true,
        quantity,
        byRisk,
        byAllocation,
        byCapital,
        binding: quantity > 0 ? binding : null,
        capitalRequiredBase: costFor(quantity),
        riskAtStopBase,
        rewardBase,
        rewardRisk,
        rewardRiskNet,
        perUnitRiskBase: perUnitRisk * fx,
        violations,
        notes,
    };
}
