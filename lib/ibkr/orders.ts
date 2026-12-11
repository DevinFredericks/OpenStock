// Pending broker orders: which are purchases committing cash, which are exits, and how much capital the
// purchases tie up. Pure. Amounts are estimates: a limit is the most a buy can cost, a market or stop entry
// is valued at the current price or its trigger and flagged as estimated.

import type { CoverageOrder } from '@/lib/ibkr/coverage';
import { STOP_TYPES, awaitingParent } from '@/lib/ibkr/coverage';

export type PendingOrder = CoverageOrder & {
    conid: number | null;
    currency: string;
    multiplier: number;
    symbol: string;
};

export type OrderRole = 'entry' | 'attached_exit' | 'exit_stop' | 'exit_limit' | 'exit_other' | 'cover' | 'unknown';

// What an order does relative to the current position in that contract.
export function orderRole(o: Pick<PendingOrder, 'action' | 'orderType' | 'whyHeld'>, positionQty: number): OrderRole {
    const action = (o.action ?? '').toUpperCase();
    const type = (o.orderType ?? '').toUpperCase();
    if (action !== 'BUY' && action !== 'SELL') return 'unknown';
    if (awaitingParent(o)) return 'attached_exit'; // a bracket's stop or target, live only once its entry fills
    const closes = (positionQty > 0 && action === 'SELL') || (positionQty < 0 && action === 'BUY');
    if (!closes) return 'entry'; // a buy with no short, or a sell with no long (opens/extends a short)
    if (STOP_TYPES.has(type)) return 'exit_stop';
    if (type === 'LMT') return 'exit_limit';
    return positionQty < 0 ? 'cover' : 'exit_other';
}

export type Commitment = {
    permId: number | null;
    symbol: string;
    currency: string;
    quantity: number;
    pricePerUnit: number | null;
    amount: number | null; // in the order's currency
    amountBase: number | null;
    estimated: boolean;
    conditional: boolean;
    reason?: string;
};

export type CommittedCapital = {
    committedBase: number; // purchase orders that can execute now
    conditionalBase: number; // purchase orders waiting on a condition (not in committedBase)
    unknown: Commitment[]; // could not be valued (no price, or no FX rate)
    items: Commitment[];
};

// Capital tied up by pending purchases (BUY orders that open or add to a long). OCA alternatives count once:
// the largest of the group, since only one can fill. Bracket children are exits and never count.
export function committedCapital(
    orders: PendingOrder[],
    positionQtyByConid: Map<number, number>,
    priceByConid: Map<number, number | null>,
    rateToBase: (currency: string) => number | null,
): CommittedCapital {
    const items: (Commitment & { oca: string | null })[] = [];
    for (const o of orders) {
        if (!o.active || (o.action ?? '').toUpperCase() !== 'BUY' || o.parentId || awaitingParent(o)) continue;
        const pos = o.conid !== null ? positionQtyByConid.get(o.conid) ?? 0 : 0;
        if (pos < 0) continue; // a buy against a short covers it: no new capital at risk
        const qty = o.remaining ?? Math.max(0, (o.totalQuantity ?? 0) - (o.filled ?? 0));
        if (qty <= 0) continue;
        const type = (o.orderType ?? '').toUpperCase();
        let px: number | null = null;
        let estimated = false;
        if (type === 'LMT' || type === 'STP LMT' || type === 'LIT' || type === 'TRAIL LIMIT') px = o.lmtPrice;
        else if (type === 'STP' || type === 'MIT') { px = o.auxPrice; estimated = true; }
        else if (type === 'TRAIL') { px = o.trailStopPrice; estimated = true; }
        else { px = o.conid !== null ? priceByConid.get(o.conid) ?? null : null; estimated = true; }
        const amount = px !== null ? qty * px * (o.multiplier || 1) : null;
        const rate = rateToBase(o.currency);
        items.push({
            permId: o.permId,
            symbol: o.symbol,
            currency: o.currency,
            quantity: qty,
            pricePerUnit: px,
            amount,
            amountBase: amount !== null && rate !== null ? amount * rate : null,
            estimated,
            conditional: o.hasConditions,
            reason: px === null ? 'no price to value this order' : rate === null ? `no ${o.currency} exchange rate` : undefined,
            oca: o.ocaGroup,
        });
    }

    // One per OCA group: the largest amount
    const seen = new Map<string, Commitment>();
    const counted: Commitment[] = [];
    for (const { oca, ...c } of items) {
        if (!oca) { counted.push(c); continue; }
        const prev = seen.get(oca);
        if (!prev || (c.amountBase ?? 0) > (prev.amountBase ?? 0)) seen.set(oca, c);
    }
    counted.push(...seen.values());

    let committedBase = 0;
    let conditionalBase = 0;
    const unknown: Commitment[] = [];
    for (const c of counted) {
        if (c.amountBase === null) { unknown.push(c); continue; }
        if (c.conditional) conditionalBase += c.amountBase;
        else committedBase += c.amountBase;
    }
    return { committedBase, conditionalBase, unknown, items: counted };
}

// Cash you could still put to work: cash minus what pending purchases would use. Margin is never added:
// buying power is shown separately because it includes borrowing capacity.
export function uncommittedCash(totalCashBase: number | null, committedBase: number): number | null {
    return totalCashBase === null ? null : totalCashBase - committedBase;
}
