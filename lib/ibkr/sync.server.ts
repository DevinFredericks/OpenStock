// Pulls the latest snapshot from the local service and imports it. Server only.
// A failed or invalid pull is recorded as a failure and changes nothing: the last good data stays in place.

import { connectToDatabase } from '@/database/mongoose';
import { brokerConnectionModel } from '@/database/models/broker-connection.model';
import { callService } from '@/lib/ibkr/client.server';
import { importSnapshot, recordSyncFailure, type ImportResult } from '@/lib/ibkr/import.server';
import { parseSnapshot, type IbSnapshot } from '@/lib/ibkr/snapshot';

export async function fetchSnapshot(): Promise<{ ok: true; snapshot: IbSnapshot } | { ok: false; error: string }> {
    const res = await callService<unknown>('/snapshot', { timeoutMs: 15000 });
    if (!res.ok) return { ok: false, error: res.status === 404 ? 'The IBKR service has no successful snapshot yet (is TWS/IB Gateway running and logged in?)' : res.error };
    const parsed = parseSnapshot(res.data);
    return parsed.ok ? parsed : { ok: false, error: `Snapshot rejected: ${parsed.error}` };
}

// One user's manual "Sync now": ask the service for a fresh snapshot, then import it.
export async function syncForUser(userId: string, trigger = true): Promise<ImportResult> {
    if (trigger) {
        const run = await callService<{ ok: boolean; error?: string }>('/sync', { method: 'POST', timeoutMs: 90000 });
        if (!run.ok) {
            await recordSyncFailure(userId, run.error);
            return { ok: false, error: run.error };
        }
    }
    const snap = await fetchSnapshot();
    if (!snap.ok) {
        await recordSyncFailure(userId, snap.error);
        return { ok: false, error: snap.error };
    }
    return importSnapshot(userId, snap.snapshot);
}

// After the service syncs on its own schedule: import for every user who linked one of the snapshot's accounts.
export async function importForLinkedUsers(): Promise<{ ok: boolean; users: number; error?: string }> {
    const snap = await fetchSnapshot();
    if (!snap.ok) return { ok: false, users: 0, error: snap.error };
    const ids = snap.snapshot.accounts.map((a) => a.accountId);
    const db = await connectToDatabase();
    const conns = await brokerConnectionModel(db).find({ accountIds: { $in: ids } }, { userId: 1 }).lean();
    for (const c of conns) {
        const r = await importSnapshot(c.userId, snap.snapshot);
        if (!r.ok) await recordSyncFailure(c.userId, r.error);
    }
    return { ok: true, users: conns.length };
}
