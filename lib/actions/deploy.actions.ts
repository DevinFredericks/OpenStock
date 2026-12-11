'use server';

// Capital deployment mandates and their assignments. Bookkeeping only: nothing here reads from or writes to the
// broker beyond what Phase 2 already synced, and no order is ever placed.

import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { brokerOrderModel } from '@/database/models/broker-order.model';
import { executionModel } from '@/database/models/execution.model';
import { instrumentModel } from '@/database/models/instrument.model';
import { mandateAssignmentModel } from '@/database/models/mandate-assignment.model';
import { mandateModel } from '@/database/models/mandate.model';
import { portfolioAccountModel } from '@/database/models/portfolio-account.model';
import { positionModel } from '@/database/models/position.model';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { watchlistListModel } from '@/database/models/watchlist-list.model';
import { requireUserId } from '@/lib/better-auth/auth';
import { InputError, currency, number, objectId, oneOf, run, text, type ActionResult } from '@/lib/actions/validate';
import { environmentsCompatible, type Environment } from '@/lib/deploy/mandate.server';
import { getFxRates } from '@/lib/terminal/market.server';
import { ASSET_TYPES } from '@/lib/terminal/types';

const refresh = () => { for (const p of ['/deployment', '/command-center', '/opportunities']) revalidatePath(p); };

async function environmentsOf(userId: string, accountIds: string[]): Promise<Map<string, Environment>> {
    const db = await connectToDatabase();
    const accs = await portfolioAccountModel(db).find({ userId, _id: { $in: accountIds.map((a) => objectId(a, 'Account')) } }).lean();
    return new Map(accs.map((a) => [String(a._id), a.type === 'manual' ? 'manual' : a.broker?.environment === 'paper' || a.broker?.environment === 'live' ? a.broker.environment : 'unknown']));
}

export type MandateInput = {
    id?: string;
    name: string;
    description?: string;
    budget: number | string;
    baseCurrency: string;
    startDate: string;
    horizonDays?: number | string | null;
    minCashReserve?: number | string | null;
    maxPositionPct?: number | string | null; // percent, as typed
    maxSectorPct?: number | string | null;
    maxAggregateRiskPct?: number | string | null;
    riskBasis: string;
    riskValue: number | string; // percent for budget/equity/remaining, amount for fixed
    minRewardRisk?: number | string | null;
    paceDaily?: number | string | null;
    paceWeekly?: number | string | null;
    recycle: string;
    accountIds: string[];
    eligibleWatchlists?: string[];
    eligibleAssetTypes?: string[];
    strategyProfileId?: string | null;
    priority?: number | string | null;
};

export async function saveMandate(input: MandateInput): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const pct = (v: unknown, field: string, max = 100) => {
            const n = number(v, field);
            if (n === undefined) return null;
            if (n <= 0 || n > max) throw new InputError(`${field} must be above 0 and at most ${max}%`);
            return n / 100;
        };
        const startDate = String(input.startDate ?? '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(Date.parse(startDate))) throw new InputError('Start date is required');
        const basis = oneOf(input.riskBasis, ['budget', 'equity', 'remaining', 'fixed'] as const, 'Risk basis');
        const riskValue = number(input.riskValue, 'Risk per trade', { required: true, nonZero: true })!;
        if (basis !== 'fixed' && riskValue > 10) throw new InputError('Risk per trade must be at most 10%');
        const budget = number(input.budget, 'Budget', { required: true, nonZero: true })!;
        const minCashReserve = number(input.minCashReserve, 'Minimum cash reserve') ?? 0;
        if (minCashReserve >= budget) throw new InputError('The minimum reserve must be smaller than the budget');

        const accountIds = [...new Set((input.accountIds ?? []).map(String))];
        if (!accountIds.length) throw new InputError('Choose at least one account whose cash funds this mandate');
        const envs = await environmentsOf(userId, accountIds);
        if (envs.size !== accountIds.length) throw new InputError('Account not found');
        const compat = environmentsCompatible([...envs.values()]);
        if (!compat.ok) throw new InputError(compat.reason);

        const lists = (input.eligibleWatchlists ?? []).map(String);
        const named = lists.filter((l) => l !== 'starred');
        if (named.length && (await watchlistListModel(db).countDocuments({ userId, _id: { $in: named.map((l) => objectId(l, 'Watchlist')) } })) !== named.length) throw new InputError('Watchlist not found');
        const types = (input.eligibleAssetTypes ?? []).map(String);
        for (const t of types) oneOf(t, ASSET_TYPES, 'Asset type');
        const profileId = input.strategyProfileId ? String(objectId(input.strategyProfileId, 'Strategy profile')) : null;
        if (profileId && !(await strategyProfileModel(db).exists({ _id: profileId, userId }))) throw new InputError('Strategy profile not found');

        const fields = {
            name: text(input.name, 'Name', 80, true)!,
            description: text(input.description, 'Description', 2000) ?? '',
            budget,
            baseCurrency: currency(input.baseCurrency, 'Mandate currency'),
            startDate,
            horizonDays: number(input.horizonDays, 'Horizon (days)', { min: 1 }) ?? null,
            minCashReserve,
            maxPositionPct: pct(input.maxPositionPct, 'Maximum position'),
            maxSectorPct: pct(input.maxSectorPct, 'Maximum sector'),
            maxAggregateRiskPct: pct(input.maxAggregateRiskPct, 'Maximum aggregate risk', 50),
            riskPerTrade: { basis, value: basis === 'fixed' ? riskValue : riskValue / 100 },
            minRewardRisk: number(input.minRewardRisk, 'Minimum reward-to-risk') ?? null,
            pacing: { daily: number(input.paceDaily, 'Daily pace') || null, weekly: number(input.paceWeekly, 'Weekly pace') || null },
            recycle: oneOf(input.recycle, ['none', 'cost', 'proceeds'] as const, 'Returned capital', 'cost'),
            accountIds,
            eligibleWatchlists: lists,
            eligibleAssetTypes: types,
            strategyProfileId: profileId,
            priority: number(input.priority, 'Priority') ?? 100,
        };
        const Mandates = mandateModel(db);
        if (input.id) {
            const _id = objectId(input.id, 'Mandate');
            // Assignments must stay within the mandate's accounts
            const assigned = await mandateAssignmentModel(db).find({ userId, mandateId: String(_id) }, { accountId: 1 }).lean();
            if (assigned.some((a) => a.accountId && !accountIds.includes(a.accountId))) throw new InputError('Some assigned positions, orders or fills belong to an account you removed. Unassign them first.');
            const res = await Mandates.updateOne({ _id, userId }, { $set: fields }, { runValidators: true });
            if (res.matchedCount === 0) throw new InputError('Mandate not found');
            refresh();
            return { ok: true, id: input.id };
        }
        const doc = await Mandates.create({ ...fields, userId, status: 'active' });
        refresh();
        return { ok: true, id: String(doc._id) };
    });
}

export async function setMandateStatus(id: string, status: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const res = await mandateModel(db).updateOne({ _id: objectId(id, 'Mandate'), userId }, { $set: { status: oneOf(status, ['active', 'paused', 'closed'] as const, 'Status') } });
        if (res.matchedCount === 0) throw new InputError('Mandate not found');
        refresh();
        return { ok: true };
    });
}

// Deletes the mandate and its assignments (the positions, orders and fills themselves are untouched).
export async function deleteMandate(id: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const _id = objectId(id, 'Mandate');
        const res = await mandateModel(db).deleteOne({ _id, userId });
        if (res.deletedCount === 0) throw new InputError('Mandate not found');
        await mandateAssignmentModel(db).deleteMany({ userId, mandateId: String(_id) });
        refresh();
        return { ok: true };
    });
}

// Assign a holding (position id), a working order (IBKR permId) or a fill (IBKR execId) to one mandate.
export async function assignToMandate(mandateId: string, kind: string, ref: string, note?: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const k = oneOf(kind, ['position', 'order', 'execution'] as const, 'Kind');
        const mandate = await mandateModel(db).findOne({ _id: objectId(mandateId, 'Mandate'), userId }).lean();
        if (!mandate) throw new InputError('Mandate not found');
        const accountByExternal = async (ext: string) => {
            const a = await portfolioAccountModel(db).findOne({ userId, externalId: ext }, { _id: 1 }).lean();
            return a ? String(a._id) : null;
        };
        let accountId: string | null = null;
        let opening: Record<string, unknown> | undefined;
        const r = String(ref ?? '');
        if (k === 'position') {
            const p = await positionModel(db).findOne({ _id: objectId(r, 'Position'), userId, status: 'open' }).lean();
            if (!p) throw new InputError('Open position not found');
            accountId = String(p.accountId);
            const inst = await instrumentModel(db).findOne({ _id: p.instrumentId, userId }).lean();
            if (!inst) throw new InputError('Instrument not found');
            const costLocal = Math.abs(p.quantity) * p.avgCost * (inst.multiplier ?? 1) + (p.fees ?? 0);
            const fx = inst.currency === mandate.baseCurrency ? 1 : (await getFxRates([inst.currency], mandate.baseCurrency))[inst.currency]?.rate ?? null;
            opening = { asOf: new Date(), conid: p.broker?.conid ?? null, instrumentId: String(inst._id), quantity: p.quantity, costLocal, currency: inst.currency, costBase: fx !== null ? costLocal * fx : null, fxRate: fx };
        } else if (k === 'order') {
            if (!/^\d{1,12}$/.test(r)) throw new InputError('Order id is not valid');
            const o = await brokerOrderModel(db).findOne({ userId, permId: Number(r) }).lean();
            if (!o) throw new InputError('Order not found');
            accountId = await accountByExternal(o.accountId);
        } else {
            if (!/^[\w.:\-]{1,80}$/.test(r)) throw new InputError('Fill id is not valid');
            const e = await executionModel(db).findOne({ userId, execId: r }).lean();
            if (!e) throw new InputError('Fill not found');
            accountId = await accountByExternal(e.accountId);
        }
        if (!accountId || !mandate.accountIds.includes(accountId)) throw new InputError('This belongs to an account that does not fund this mandate (paper and live accounts are never mixed)');
        try {
            await mandateAssignmentModel(db).create({ userId, mandateId: String(mandate._id), kind: k, ref: r, accountId, opening, note: text(note, 'Note', 500) });
        } catch (e) {
            if ((e as { code?: number }).code === 11000) throw new InputError('Already assigned to a mandate: unassign it there first, so nothing is counted twice');
            throw e;
        }
        refresh();
        return { ok: true };
    });
}

export async function unassignFromMandate(assignmentId: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const res = await mandateAssignmentModel(db).deleteOne({ _id: objectId(assignmentId, 'Assignment'), userId });
        if (res.deletedCount === 0) throw new InputError('Assignment not found');
        refresh();
        return { ok: true };
    });
}
