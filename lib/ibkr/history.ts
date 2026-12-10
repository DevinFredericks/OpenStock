// Historical-FX cost basis and deposit-adjusted performance. Pure.

export type Fill = {
    time: string; // ISO
    side: 'BOT' | 'SLD';
    shares: number; // positive
    price: number;
    multiplier: number;
    commission: number | null; // positive cost or IBKR's negative sign: absolute value is used
    fxRateToBase: number | null; // rate on the trade date (from Flex)
};

export type HistoricalCost = {
    complete: boolean; // the fills reconstruct exactly the current quantity
    reason: string | null;
    quantity: number; // reconstructed open quantity (signed)
    costLocal: number | null; // open lots at their trade prices, fees included (signed like quantity)
    costBase: number | null; // the same at each lot's own trade-date FX rate; null if any lot lacks a rate
};

type Lot = { qty: number; costLocal: number; costBase: number | null };

// FIFO lot matching over every fill of one instrument, oldest first. Works for longs and shorts.
export function historicalCost(fills: Fill[], currentQty: number): HistoricalCost {
    const sorted = [...fills].sort((a, b) => a.time.localeCompare(b.time));
    let lots: Lot[] = [];
    for (const f of sorted) {
        const signed = f.side === 'BOT' ? f.shares : -f.shares;
        const fee = Math.abs(f.commission ?? 0);
        let qtyLeft = signed;
        // Close against opposite-signed lots first
        while (qtyLeft !== 0 && lots.length && Math.sign(lots[0].qty) !== Math.sign(qtyLeft)) {
            const lot = lots[0];
            const take = Math.min(Math.abs(lot.qty), Math.abs(qtyLeft));
            const frac = take / Math.abs(lot.qty);
            const remainingFrac = 1 - frac;
            lots[0] = { qty: lot.qty * remainingFrac, costLocal: lot.costLocal * remainingFrac, costBase: lot.costBase === null ? null : lot.costBase * remainingFrac };
            if (Math.abs(lots[0].qty) < 1e-9) lots = lots.slice(1);
            qtyLeft += Math.sign(lot.qty) * take; // qtyLeft moves toward 0
        }
        if (Math.abs(qtyLeft) > 1e-9) {
            const share = Math.abs(qtyLeft) / f.shares;
            const costLocal = qtyLeft * f.price * f.multiplier + Math.sign(qtyLeft) * fee * share;
            lots.push({ qty: qtyLeft, costLocal, costBase: f.fxRateToBase !== null ? costLocal * f.fxRateToBase : null });
        }
    }
    const quantity = lots.reduce((s, l) => s + l.qty, 0);
    const complete = Math.abs(quantity - currentQty) < 1e-6;
    const anyMissingFx = lots.some((l) => l.costBase === null);
    return {
        complete,
        reason: !complete ? `fills reconstruct ${round(quantity)} but the position is ${currentQty}: history before the imported period is missing`
            : anyMissingFx ? 'some lots have no trade-date FX rate' : null,
        quantity,
        costLocal: lots.length ? lots.reduce((s, l) => s + l.costLocal, 0) : null,
        costBase: lots.length && !anyMissingFx ? lots.reduce((s, l) => s + (l.costBase as number), 0) : null,
    };
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

// Base-currency P&L split into the price move and the currency move.
// marketValueLocal at today's rate minus cost at the trade-date rates.
export function baseCurrencyPnl(marketValueLocal: number, rateNow: number, cost: HistoricalCost) {
    if (!cost.complete || cost.costBase === null || cost.costLocal === null) return null;
    const valueBase = marketValueLocal * rateNow;
    const total = valueBase - cost.costBase;
    const priceEffect = (marketValueLocal - cost.costLocal) * rateNow;
    return { total, priceEffect, fxEffect: total - priceEffect };
}

// ---- Performance net of deposits and withdrawals ----

export type Flow = { at: string; amountBase: number }; // + deposit, - withdrawal

// Gain from investing over a period: change in value minus money added. Deposits are not returns.
export function investmentGain(startValue: number, endValue: number, flows: Flow[]): number {
    return endValue - startValue - flows.reduce((s, f) => s + f.amountBase, 0);
}

// Modified Dietz return: gain over the average capital employed, each flow weighted by the time it was invested.
export function modifiedDietz(startValue: number, endValue: number, flows: Flow[], start: string, end: string): number | null {
    const t0 = Date.parse(start);
    const t1 = Date.parse(end);
    if (!(t1 > t0)) return null;
    const span = t1 - t0;
    let weighted = 0;
    for (const f of flows) {
        const t = Date.parse(f.at);
        if (t < t0 || t > t1) continue;
        weighted += ((t1 - t) / span) * f.amountBase;
    }
    const denominator = startValue + weighted;
    if (denominator <= 0) return null;
    const inPeriod = flows.filter((f) => Date.parse(f.at) >= t0 && Date.parse(f.at) <= t1);
    return investmentGain(startValue, endValue, inPeriod) / denominator;
}

// ---- Original trade risk ----

export type StopSeen = { side: 'BUY' | 'SELL'; initialTrigger: number; firstSeenAt: string };

// Risk at entry: for the current holding period (since the position was last flat), the distance from each
// opening fill to the first protective stop seen after the position opened. Null when history doesn't reach the
// start of the holding period or no stop was ever recorded: then it is unknown, not zero.
export function originalRisk(fills: Fill[], currentQty: number, stops: StopSeen[]): { risk: number; stop: number; entryQty: number } | null {
    const sorted = [...fills].sort((a, b) => a.time.localeCompare(b.time));
    let qty = 0;
    let runStart = -1;
    for (let i = 0; i < sorted.length; i++) {
        const before = qty;
        qty += sorted[i].side === 'BOT' ? sorted[i].shares : -sorted[i].shares;
        if (Math.abs(before) < 1e-9 && Math.abs(qty) > 1e-9) runStart = i;
        else if (Math.sign(before) !== Math.sign(qty) && Math.abs(qty) > 1e-9) runStart = i; // flipped through zero
    }
    if (runStart < 0 || Math.abs(qty - currentQty) > 1e-6) return null;
    const long = qty > 0;
    const startTime = sorted[runStart].time;
    const stop = stops
        .filter((s) => s.side === (long ? 'SELL' : 'BUY') && s.firstSeenAt >= startTime.slice(0, 10))
        // Earliest first; stops first seen in the same sync: the one that would trigger first
        .sort((a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt) || (long ? b.initialTrigger - a.initialTrigger : a.initialTrigger - b.initialTrigger))[0];
    if (!stop) return null;
    let risk = 0;
    let entryQty = 0;
    for (const f of sorted.slice(runStart)) {
        const opening = long ? f.side === 'BOT' : f.side === 'SLD';
        if (!opening || f.time > stop.firstSeenAt) continue;
        risk += Math.max(0, long ? f.price - stop.initialTrigger : stop.initialTrigger - f.price) * f.shares * f.multiplier;
        entryQty += f.shares;
    }
    return entryQty > 0 ? { risk, stop: stop.initialTrigger, entryQty } : null;
}
