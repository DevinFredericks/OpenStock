// Decides what an imported snapshot changes. Pure, so idempotency and ordering rules are unit-tested.
//
//  - A snapshot no newer than the last one applied is skipped (duplicate delivery, out-of-order hook calls).
//  - Positions are keyed by account + conid. One missing from the snapshot is closed only when that account's
//    position list is marked complete; an incomplete or failed snapshot never closes anything.
//  - Orders are keyed by permId. One that disappeared is marked inactive only when the order list is complete.
//  - Executions are keyed by execId and are insert-once.

export function shouldApplySnapshot(takenAt: string, lastAppliedAt: string | null | undefined): boolean {
    if (!lastAppliedAt) return true;
    return Date.parse(takenAt) > Date.parse(lastAppliedAt);
}

export const positionKey = (account: string, conid: number) => `${account}:${conid}`;

export type PositionPlan = { upsert: string[]; close: string[] };

export function planPositions(
    accountId: string,
    complete: boolean,
    snapshotKeys: { key: string; quantity: number }[],
    openKeysInDb: string[],
): PositionPlan {
    const held = snapshotKeys.filter((p) => p.quantity !== 0).map((p) => p.key);
    const heldSet = new Set(held);
    const flat = snapshotKeys.filter((p) => p.quantity === 0).map((p) => p.key);
    const mine = openKeysInDb.filter((k) => k.startsWith(`${accountId}:`));
    // Zero-quantity rows mean IBKR itself says the position is closed, so they close even in a partial snapshot.
    const close = complete ? mine.filter((k) => !heldSet.has(k)) : mine.filter((k) => flat.includes(k));
    return { upsert: held, close: [...new Set(close)] };
}

export type OrderPlan = { upsert: number[]; deactivate: number[] };

export function planOrders(snapshotPermIds: number[], complete: boolean, activePermIdsInDb: number[]): OrderPlan {
    const seen = new Set(snapshotPermIds);
    return {
        upsert: [...seen],
        deactivate: complete ? activePermIdsInDb.filter((id) => !seen.has(id)) : [],
    };
}

export function newExecutionIds(snapshotExecIds: string[], existingExecIds: string[]): string[] {
    const have = new Set(existingExecIds);
    return [...new Set(snapshotExecIds)].filter((id) => !have.has(id));
}

// How old brokerage data is allowed to get before the UI calls it stale: two missed sync intervals.
export function brokerDataStatus(lastSuccessAt: string | null, intervalMinutes: number, now: Date): 'fresh' | 'stale' | 'never' {
    if (!lastSuccessAt) return 'never';
    const age = now.getTime() - Date.parse(lastSuccessAt);
    return age > Math.max(2 * intervalMinutes, 10) * 60_000 ? 'stale' : 'fresh';
}

// Order fields IBKR can clear between syncs. A null in the snapshot means "no longer set": remove the stored value.
const CLEARABLE_ORDER_FIELDS = [
    'parentId', 'totalQuantity', 'filled', 'remaining', 'avgFillPrice', 'lmtPrice', 'auxPrice', 'trailStopPrice',
    'trailingPercent', 'goodTillDate', 'ocaGroup', 'conditions', 'whyHeld',
] as const;

export function clearedOrderFields(o: Partial<Record<(typeof CLEARABLE_ORDER_FIELDS)[number], unknown>>): string[] {
    return CLEARABLE_ORDER_FIELDS.filter((k) => o[k] === null || o[k] === undefined);
}
