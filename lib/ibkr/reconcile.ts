// Matching manual positions to broker positions, so a holding entered by hand before IBKR was connected can be
// linked to its broker record instead of being counted twice. Pure. Nothing merges automatically: the user
// confirms each link, because two records with the same ticker are not necessarily the same holding.

export type ReconcileSide = {
    id: string;
    instrumentId: string;
    conid: number | null;
    assetType: string;
    symbol: string;
    exchange: string;
    currency: string;
    quantity: number;
};

export type Match = { brokerId: string; confidence: 'exact' | 'likely' | 'weak'; reason: string; quantityDiffers: boolean };

const norm = (s: string) => s.trim().toUpperCase().replace(/[\s.]+/g, ' ');

export function reconcileCandidates(manual: ReconcileSide, broker: ReconcileSide[]): Match[] {
    const out: Match[] = [];
    for (const b of broker) {
        const sameDirection = Math.sign(b.quantity) === Math.sign(manual.quantity);
        let confidence: Match['confidence'] | null = null;
        let reason = '';
        if (manual.instrumentId === b.instrumentId || (manual.conid !== null && manual.conid === b.conid)) {
            confidence = 'exact';
            reason = 'Same instrument';
        } else if (norm(manual.symbol) === norm(b.symbol) && manual.currency === b.currency && manual.assetType === b.assetType) {
            confidence = manual.exchange === b.exchange ? 'likely' : 'weak';
            reason = manual.exchange === b.exchange ? 'Same symbol, exchange and currency' : `Same symbol and currency, exchange ${manual.exchange} vs ${b.exchange}`;
        }
        if (!confidence) continue;
        if (!sameDirection) {
            confidence = 'weak';
            reason += '; one is long and the other short';
        }
        out.push({ brokerId: b.id, confidence, reason, quantityDiffers: Math.abs(b.quantity - manual.quantity) > 1e-9 });
    }
    const rank = { exact: 0, likely: 1, weak: 2 };
    return out.sort((a, b) => rank[a.confidence] - rank[b.confidence]);
}

// Which user-owned fields move to the broker position on a merge: only the ones the broker record lacks.
// Never overwrites a value already set on the broker position.
export function fieldsToCarry(
    manual: { plannedStop: number | null; plannedTarget: number | null; notes: string | null },
    broker: { plannedStop: number | null; plannedTarget: number | null; notes: string | null },
): Partial<{ plannedStop: number; plannedTarget: number; notes: string }> {
    const out: Partial<{ plannedStop: number; plannedTarget: number; notes: string }> = {};
    if (broker.plannedStop === null && manual.plannedStop !== null) out.plannedStop = manual.plannedStop;
    if (broker.plannedTarget === null && manual.plannedTarget !== null) out.plannedTarget = manual.plannedTarget;
    if (!broker.notes && manual.notes) out.notes = manual.notes;
    return out;
}
