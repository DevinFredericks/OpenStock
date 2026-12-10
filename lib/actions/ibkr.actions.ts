'use server';

// Interactive Brokers actions: service settings, connection test, sync, account linking, Flex import and
// reconciliation. Read-only towards IBKR: nothing here can place, change or cancel an order (the service
// doesn't offer it). Server actions are public endpoints, so every input is validated and every query is
// scoped to the session user. The service token never leaves the server.

import { Types } from 'mongoose';
import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { requireUserId } from '@/lib/better-auth/auth';
import { brokerConnectionModel } from '@/database/models/broker-connection.model';
import { positionModel } from '@/database/models/position.model';
import { instrumentModel } from '@/database/models/instrument.model';
import { callService, type ServiceHealth, type ServiceLog } from '@/lib/ibkr/client.server';
import { importFlex, logSync, type FlexData } from '@/lib/ibkr/import.server';
import { fieldsToCarry, reconcileCandidates } from '@/lib/ibkr/reconcile';
import { ACCOUNT_ID_PATTERN } from '@/lib/ibkr/snapshot';
import { fetchSnapshot, syncForUser } from '@/lib/ibkr/sync.server';
import { importSnapshot } from '@/lib/ibkr/import.server';

export type IbkrResult<T = undefined> = { ok: true; message?: string; data?: T } | { ok: false; error: string };

class InputError extends Error {}

async function run<T>(fn: () => Promise<IbkrResult<T>>): Promise<IbkrResult<T>> {
    try {
        return await fn();
    } catch (e) {
        if (e instanceof InputError) return { ok: false, error: e.message };
        if ((e as { code?: number })?.code === 11000) return { ok: false, error: 'That IBKR account is already linked to another user of this app' };
        if ((e as Error)?.message === 'Unauthorized') return { ok: false, error: 'Please sign in again' };
        console.error('IBKR action failed', e);
        return { ok: false, error: 'Something went wrong. Nothing was changed.' };
    }
}

const refresh = () => {
    for (const p of ['/command-center', '/portfolio', '/risk', '/settings']) revalidatePath(p);
};

// ---- Service settings ----

export type IbkrSettingsInput = { host: string; port: number | string; clientId: number | string; autoSync: boolean; intervalMinutes: number | string };

function parseSettings(input: IbkrSettingsInput) {
    const host = String(input.host ?? '').trim();
    // The service also refuses non-local hosts; checked here too so the form gets a clear message
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new InputError('Host must be 127.0.0.1 or localhost: TWS / IB Gateway runs on this Mac');
    const port = Number(input.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new InputError('Port must be a whole number (7497 TWS paper, 7496 TWS live, 4002 Gateway paper, 4001 Gateway live)');
    const clientId = Number(input.clientId);
    if (!Number.isInteger(clientId) || clientId < 0 || clientId > 999_999) throw new InputError('Client ID must be a whole number from 0 to 999999');
    const interval = Number(input.intervalMinutes);
    if (!Number.isInteger(interval) || interval < 1 || interval > 1440) throw new InputError('Sync interval must be 1 to 1440 minutes');
    return { host, port, client_id: clientId, auto_sync: input.autoSync === true, sync_interval_minutes: interval };
}

export async function saveIbkrSettings(input: IbkrSettingsInput): Promise<IbkrResult> {
    return run(async () => {
        const userId = await requireUserId();
        const body = parseSettings(input);
        const res = await callService('/config', { method: 'PUT', body });
        if (!res.ok) return { ok: false, error: res.error };
        await logSync(userId, 'config', true, `Service settings saved: ${body.host}:${body.port}, client ${body.client_id}, auto sync ${body.auto_sync ? `every ${body.sync_interval_minutes} min` : 'off'}`);
        refresh();
        return { ok: true, message: 'Saved. The service reconnects with the new settings.' };
    });
}

export async function testIbkrConnection(input: IbkrSettingsInput): Promise<IbkrResult<{ accounts: string[] }>> {
    return run(async () => {
        await requireUserId();
        const body = parseSettings(input);
        const res = await callService<{ ok: boolean; accounts?: string[]; message?: string; error?: string }>('/test-connection', { method: 'POST', body, timeoutMs: 20000 });
        if (!res.ok) return { ok: false, error: res.error };
        if (!res.data.ok) return { ok: false, error: res.data.error ?? 'Connection failed' };
        return { ok: true, message: res.data.message, data: { accounts: res.data.accounts ?? [] } };
    });
}

// ---- Sync ----

export async function syncIbkrNow(): Promise<IbkrResult> {
    return run(async () => {
        const userId = await requireUserId();
        const r = await syncForUser(userId, true);
        refresh();
        if (!r.ok) return { ok: false, error: `${r.error}. Showing the last successful sync.` };
        if (r.skipped) return { ok: true, message: r.reason === 'no IBKR accounts linked' ? 'Synced the service, but no accounts are linked yet' : 'Already up to date' };
        return { ok: true, message: `Synced: ${r.counts.positions} positions, ${r.counts.orders} orders, ${r.counts.executions} new executions${r.warnings.length ? `, ${r.warnings.length} warning(s)` : ''}` };
    });
}

// ---- Accounts ----

// Links IBKR accounts to this user. Only accounts the local service actually reports can be linked, and an
// account can belong to one user (unique index), so other users of the same app can't see it.
export async function linkIbkrAccounts(accountIds: string[]): Promise<IbkrResult> {
    return run(async () => {
        const userId = await requireUserId();
        if (!Array.isArray(accountIds) || accountIds.length === 0 || accountIds.length > 20) throw new InputError('Choose at least one account');
        const ids = [...new Set(accountIds.map((a) => String(a).trim().toUpperCase()))];
        if (ids.some((a) => !ACCOUNT_ID_PATTERN.test(a))) throw new InputError('Account id is not valid');
        const health = await callService<ServiceHealth>('/health');
        if (!health.ok) return { ok: false, error: health.error };
        const snap = await fetchSnapshot();
        const reported = new Set([...health.data.accounts, ...(snap.ok ? snap.snapshot.accounts.map((a) => a.accountId) : [])]);
        const unknown = ids.filter((a) => !reported.has(a));
        if (unknown.length) throw new InputError(`${unknown.join(', ')} is not reported by the connected IBKR session`);

        const db = await connectToDatabase();
        await brokerConnectionModel(db).updateOne(
            { userId },
            { $addToSet: { accountIds: { $each: ids } }, $setOnInsert: { userId, provider: 'ibkr' }, $unset: { lastSnapshotAt: 1 } },
            { upsert: true },
        );
        await logSync(userId, 'config', true, `Linked IBKR account(s) ${ids.join(', ')}`);
        // Import right away from the last snapshot the service holds
        if (snap.ok) await importSnapshot(userId, snap.snapshot);
        refresh();
        return { ok: true, message: `Linked ${ids.join(', ')}` };
    });
}

// Hides an account's data in the app. Nothing is deleted, so linking again restores it.
export async function unlinkIbkrAccount(accountId: string): Promise<IbkrResult> {
    return run(async () => {
        const userId = await requireUserId();
        const id = String(accountId ?? '').trim().toUpperCase();
        if (!ACCOUNT_ID_PATTERN.test(id)) throw new InputError('Account id is not valid');
        const db = await connectToDatabase();
        await brokerConnectionModel(db).updateOne({ userId }, { $pull: { accountIds: id } });
        await logSync(userId, 'config', true, `Unlinked IBKR account ${id} (its data is kept but hidden)`);
        refresh();
        return { ok: true, message: `Unlinked ${id}` };
    });
}

// ---- Flex (history) ----

export async function importIbkrFlex(): Promise<IbkrResult> {
    return run(async () => {
        const userId = await requireUserId();
        const res = await callService<FlexData>('/flex/import', { method: 'POST', timeoutMs: 180000 });
        if (!res.ok) {
            await logSync(userId, 'flex', false, res.error);
            return { ok: false, error: res.error };
        }
        const r = await importFlex(userId, res.data);
        if (!r.ok) return r;
        refresh();
        const c = r.counts;
        return { ok: true, message: `History imported: ${c.tradesNew} new trades, ${c.tradesUpdated} enriched, ${c.cash} cash transactions, ${c.fxRates} FX rates (repeat imports add nothing)` };
    });
}

// ---- Logs ----

export async function getIbkrServiceLogs(): Promise<IbkrResult<ServiceLog[]>> {
    return run(async () => {
        await requireUserId();
        const res = await callService<ServiceLog[]>('/logs');
        return res.ok ? { ok: true, data: res.data.slice(-100) } : { ok: false, error: res.error };
    });
}

// ---- Broker positions: the user's own fields only ----

const optionalPrice = (v: unknown, field: string): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new InputError(`${field} must be a positive number`);
    return n;
};

// Planned stop, planned target and notes on a broker position. Quantity, cost and prices come from IBKR and
// can't be changed here.
export async function saveBrokerPositionPlan(positionId: string, input: { plannedStop?: unknown; plannedTarget?: unknown; notes?: unknown }): Promise<IbkrResult> {
    return run(async () => {
        const userId = await requireUserId();
        if (!Types.ObjectId.isValid(positionId)) throw new InputError('Position not found');
        const plannedStop = optionalPrice(input.plannedStop, 'Planned stop');
        const plannedTarget = optionalPrice(input.plannedTarget, 'Planned target');
        const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 2000) : '';
        const db = await connectToDatabase();
        const set: Record<string, unknown> = {};
        const unset: Record<string, 1> = {};
        (plannedStop === null ? unset : set).plannedStop = plannedStop ?? 1;
        (plannedTarget === null ? unset : set).plannedTarget = plannedTarget ?? 1;
        (notes ? set : unset).notes = notes || 1;
        const res = await positionModel(db).updateOne(
            { _id: positionId, userId, source: 'ibkr' },
            { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) },
        );
        if (res.matchedCount === 0) return { ok: false, error: 'Broker position not found' };
        refresh();
        return { ok: true, message: 'Saved' };
    });
}

// ---- Reconciliation ----

export type ReconcileCandidate = { manualId: string; manualLabel: string; matches: { brokerId: string; label: string; confidence: string; reason: string; quantityDiffers: boolean }[] };

export async function mergeManualPosition(manualId: string, brokerId: string): Promise<IbkrResult> {
    return run(async () => {
        const userId = await requireUserId();
        if (!Types.ObjectId.isValid(manualId) || !Types.ObjectId.isValid(brokerId)) throw new InputError('Position not found');
        const db = await connectToDatabase();
        const Position = positionModel(db);
        const [manual, broker] = await Promise.all([
            Position.findOne({ _id: manualId, userId, source: 'manual', status: 'open', mergedIntoId: { $exists: false } }).lean(),
            Position.findOne({ _id: brokerId, userId, source: 'ibkr', status: 'open' }).lean(),
        ]);
        if (!manual || !broker) return { ok: false, error: 'Position not found, already merged, or closed' };
        // Only allow a merge the matcher considers plausible
        const insts = await instrumentModel(db).find({ userId, _id: { $in: [manual.instrumentId, broker.instrumentId] } }).lean();
        const inst = (id: unknown) => insts.find((i) => String(i._id) === String(id));
        const mi = inst(manual.instrumentId);
        const bi = inst(broker.instrumentId);
        if (!mi || !bi) return { ok: false, error: 'Instrument not found' };
        const side = (p: typeof manual, i: typeof mi) => ({ id: String(p._id), instrumentId: String(i._id), conid: i.ibkrConid ?? null, assetType: i.assetType, symbol: i.symbol, exchange: i.exchange, currency: i.currency, quantity: p.quantity });
        if (reconcileCandidates(side(manual, mi), [side(broker, bi)]).length === 0) throw new InputError('These positions are different instruments');

        const carry = fieldsToCarry(
            { plannedStop: manual.plannedStop ?? null, plannedTarget: manual.plannedTarget ?? null, notes: manual.notes ?? null },
            { plannedStop: broker.plannedStop ?? null, plannedTarget: broker.plannedTarget ?? null, notes: broker.notes ?? null },
        );
        if (Object.keys(carry).length) await Position.updateOne({ _id: broker._id, userId }, { $set: carry });
        await Position.updateOne({ _id: manual._id, userId }, { $set: { mergedIntoId: broker._id, mergedAt: new Date() } });
        await logSync(userId, 'reconcile', true, `Linked manual ${mi.symbol} (${manual.quantity}) to IBKR position (${broker.quantity})${Object.keys(carry).length ? `; carried ${Object.keys(carry).join(', ')}` : ''}`);
        refresh();
        return { ok: true, message: 'Linked. The manual record is kept as history and no longer counted.' };
    });
}

export async function unmergeManualPosition(manualId: string): Promise<IbkrResult> {
    return run(async () => {
        const userId = await requireUserId();
        if (!Types.ObjectId.isValid(manualId)) throw new InputError('Position not found');
        const db = await connectToDatabase();
        const res = await positionModel(db).updateOne({ _id: manualId, userId, source: 'manual', mergedIntoId: { $exists: true } }, { $unset: { mergedIntoId: 1, mergedAt: 1 } });
        if (res.matchedCount === 0) return { ok: false, error: 'Merged position not found' };
        await logSync(userId, 'reconcile', true, 'Unlinked a manual position from its IBKR position');
        refresh();
        return { ok: true, message: 'Unlinked: the manual position counts again' };
    });
}
