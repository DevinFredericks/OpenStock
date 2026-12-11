// Stop-loss coverage from actual broker orders. Pure and deterministic.
//
// What counts as protection for a position:
//   - an active order on the closing side (SELL for a long, BUY for a short)
//   - of a stop type (STP, STP LMT, TRAIL, TRAIL LIMIT) with a known trigger price
//   - without conditions (a conditional order may never become live)
//   - not the child of a bracket whose entry hasn't filled (it protects a position that doesn't exist yet)
// Orders in one OCA group are mutually exclusive: only the one that would trigger first counts.
// Remaining quantities are allocated nearest-stop-first and never beyond the position size.
// Stop-based risk is an estimate: gaps and stop-limit orders can fill worse than the trigger, or not at all.

export const STOP_TYPES = new Set(['STP', 'STP LMT', 'TRAIL', 'TRAIL LIMIT', 'STP PRT']);

export type CoverageOrder = {
    permId: number | null;
    orderId: number | null;
    clientId: number | null;
    parentId: number | null;
    action: string | null;
    orderType: string | null;
    totalQuantity: number | null;
    filled: number | null;
    remaining: number | null;
    lmtPrice: number | null;
    auxPrice: number | null;
    trailStopPrice: number | null;
    trailingPercent: number | null;
    ocaGroup: string | null;
    hasConditions: boolean;
    active: boolean;
    // IBKR's reason an order is held. "child" = attached to a parent order that has not filled yet. Orders placed
    // in TWS / mobile reach other API clients without a parentId, so this is the only sign of a bracket child.
    whyHeld?: string | null;
};

export const awaitingParent = (o: Pick<CoverageOrder, 'whyHeld'>) => /\bchild\b/i.test(o.whyHeld ?? '');

export type CoverageInput = {
    quantity: number; // signed: negative = short
    avgCost: number;
    multiplier: number;
    price: number | null; // current price; null = unknown
    plannedStop?: number | null; // the user's own proposed stop (not an order)
};

export type ExcludedReason = 'conditional' | 'awaiting_entry' | 'no_trigger_price' | 'oca_alternative' | 'wrong_side';

export type CoveringStop = {
    permId: number | null;
    orderType: string;
    trigger: number;
    limit: number | null;
    quantity: number; // allocated to this position
    estimatedTrigger: boolean; // trailing stop with the trigger worked out here, not reported by IBKR
    stopLimit: boolean; // may not fill if the price gaps through the limit
};

export type ProtectionStatus = 'full' | 'partial' | 'none';

export type Coverage = {
    status: ProtectionStatus;
    positionQty: number;
    coveredQty: number;
    ratio: number;
    stops: CoveringStop[];
    excluded: { permId: number | null; reason: ExcludedReason }[];
    overCoverQty: number; // stop quantity beyond the position (would open the opposite side)
    riskToStop: number | null; // money lost from the current price if every covering stop fills at its trigger
    pnlAtStop: number | null; // P&L vs average cost on the covered quantity if the stops fill at their triggers
    unprotectedQty: number;
    unprotectedValue: number | null; // market value of the uncovered quantity: exposure no broker stop limits
    proposedRiskOnUnprotected: number | null; // risk to the user's planned (not placed) stop on the uncovered part
    warnings: string[];
};

const EPS = 1e-9;

function triggerOf(o: CoverageOrder, long: boolean, price: number | null): { trigger: number | null; estimated: boolean } {
    const type = (o.orderType ?? '').toUpperCase();
    if (type.startsWith('TRAIL')) {
        if (o.trailStopPrice !== null) return { trigger: o.trailStopPrice, estimated: false };
        if (price === null) return { trigger: null, estimated: true };
        if (o.trailingPercent !== null) return { trigger: long ? price * (1 - o.trailingPercent / 100) : price * (1 + o.trailingPercent / 100), estimated: true };
        if (o.auxPrice !== null) return { trigger: long ? price - o.auxPrice : price + o.auxPrice, estimated: true };
        return { trigger: null, estimated: true };
    }
    return { trigger: o.auxPrice, estimated: false };
}

const remainingOf = (o: CoverageOrder) =>
    o.remaining ?? (o.totalQuantity !== null ? Math.max(0, o.totalQuantity - (o.filled ?? 0)) : 0);

// `allOrders` is every open order (any instrument) so bracket parents can be found; `orders` those on this contract.
export function stopCoverage(p: CoverageInput, orders: CoverageOrder[], allOrders: CoverageOrder[] = orders): Coverage {
    const long = p.quantity > 0;
    const size = Math.abs(p.quantity);
    const closing = long ? 'SELL' : 'BUY';
    const excluded: Coverage['excluded'] = [];
    const warnings: string[] = [];

    type Candidate = { o: CoverageOrder; trigger: number; estimated: boolean; qty: number };
    const candidates: Candidate[] = [];
    for (const o of orders) {
        if (!o.active || !STOP_TYPES.has((o.orderType ?? '').toUpperCase())) continue;
        if ((o.action ?? '').toUpperCase() !== closing) { excluded.push({ permId: o.permId, reason: 'wrong_side' }); continue; }
        if (o.hasConditions) { excluded.push({ permId: o.permId, reason: 'conditional' }); continue; }
        if (awaitingParent(o)) { excluded.push({ permId: o.permId, reason: 'awaiting_entry' }); continue; }
        if (o.parentId) {
            const parent = allOrders.find((x) => x.orderId === o.parentId && x.clientId === o.clientId);
            // Parent still working and not fully filled: this stop belongs to an entry that hasn't happened.
            if (parent && parent.active && remainingOf(parent) > EPS) { excluded.push({ permId: o.permId, reason: 'awaiting_entry' }); continue; }
        }
        const { trigger, estimated } = triggerOf(o, long, p.price);
        if (trigger === null) { excluded.push({ permId: o.permId, reason: 'no_trigger_price' }); continue; }
        const qty = remainingOf(o);
        if (qty <= EPS) continue;
        candidates.push({ o, trigger, estimated, qty });
    }

    // Nearest to the price triggers first: highest stop for a long, lowest for a short.
    const firstFirst = (a: Candidate, b: Candidate) => (long ? b.trigger - a.trigger : a.trigger - b.trigger);
    const byGroup = new Map<string, Candidate[]>();
    const singles: Candidate[] = [];
    for (const c of candidates) {
        if (c.o.ocaGroup) byGroup.set(c.o.ocaGroup, [...(byGroup.get(c.o.ocaGroup) ?? []), c]);
        else singles.push(c);
    }
    for (const group of byGroup.values()) {
        const [winner, ...rest] = [...group].sort(firstFirst);
        singles.push(winner);
        for (const r of rest) excluded.push({ permId: r.o.permId, reason: 'oca_alternative' });
    }
    singles.sort(firstFirst);

    let left = size;
    let over = 0;
    const stops: CoveringStop[] = [];
    for (const c of singles) {
        const take = Math.min(c.qty, left);
        over += c.qty - take;
        if (take <= EPS) continue;
        left -= take;
        const type = (c.o.orderType ?? '').toUpperCase();
        stops.push({
            permId: c.o.permId,
            orderType: type,
            trigger: c.trigger,
            limit: type.includes('LMT') || type.includes('LIMIT') ? c.o.lmtPrice : null,
            quantity: take,
            estimatedTrigger: c.estimated,
            stopLimit: type.includes('LMT') || type.includes('LIMIT'),
        });
    }

    const covered = size - left;
    const m = p.multiplier || 1;
    const ref = p.price ?? p.avgCost;
    const lossPerUnit = (from: number, stop: number) => (long ? from - stop : stop - from);
    const riskToStop = stops.reduce((s, x) => s + Math.max(0, lossPerUnit(ref, x.trigger)) * x.quantity * m, 0);
    const pnlAtStop = stops.reduce((s, x) => s - lossPerUnit(p.avgCost, x.trigger) * x.quantity * m, 0);
    const unprotectedQty = Math.max(0, left);

    if (over > EPS) warnings.push(`Stop orders cover ${over} more than the position: if triggered they would open a ${long ? 'short' : 'long'} position`);
    if (stops.some((s) => s.stopLimit)) warnings.push('Stop-limit orders may not fill if the price gaps through the limit');
    if (stops.some((s) => s.estimatedTrigger)) warnings.push('A trailing stop trigger was estimated from the current price');
    if (p.price === null && stops.length) warnings.push('No current price: risk measured from average cost');
    for (const s of stops) if (p.price !== null && lossPerUnit(p.price, s.trigger) <= 0) warnings.push(`Price is already through the ${s.orderType} at ${s.trigger}`);

    return {
        status: covered >= size - EPS && size > 0 ? 'full' : covered > EPS ? 'partial' : 'none',
        positionQty: size,
        coveredQty: covered,
        ratio: size > 0 ? covered / size : 0,
        stops,
        excluded,
        overCoverQty: over,
        riskToStop: stops.length ? riskToStop : null,
        pnlAtStop: stops.length ? pnlAtStop : null,
        unprotectedQty,
        unprotectedValue: unprotectedQty > EPS && p.price !== null ? unprotectedQty * p.price * m : unprotectedQty > EPS ? null : 0,
        proposedRiskOnUnprotected:
            unprotectedQty > EPS && typeof p.plannedStop === 'number' && Number.isFinite(p.plannedStop)
                ? Math.max(0, lossPerUnit(ref, p.plannedStop)) * unprotectedQty * m
                : null,
        warnings,
    };
}
