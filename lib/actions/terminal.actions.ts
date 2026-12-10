'use server';

// Writes for the terminal: positions, cash, plans and settings. Server actions are public endpoints, so every
// input is re-validated here and every query is scoped to the session's userId (requireUserId re-checks the DB).

import { Types } from 'mongoose';
import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { requireUserId } from '@/lib/better-auth/auth';
import { instrumentModel } from '@/database/models/instrument.model';
import { positionModel } from '@/database/models/position.model';
import { portfolioAccountModel } from '@/database/models/portfolio-account.model';
import { investmentPlanModel } from '@/database/models/investment-plan.model';
import { terminalSettingsModel } from '@/database/models/terminal-settings.model';
import { getOrCreateDefaultAccount } from '@/lib/terminal/portfolio.server';
import { normalizeColumns } from '@/lib/terminal/watchlist-columns';
import { ASSET_TYPES, CURRENCY_PATTERN, PLAN_STATUSES, TIMEFRAMES, type AssetType, type PlanStatus, type Timeframe } from '@/lib/terminal/types';

export type ActionResult = { ok: true; id?: string } | { ok: false; error: string };

class InputError extends Error {}

// ---- Input parsing (throws InputError with a message fit for the form) ----

const text = (v: unknown, field: string, max: number, required = false): string | undefined => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!s) {
        if (required) throw new InputError(`${field} is required`);
        return undefined;
    }
    if (s.length > max) throw new InputError(`${field} is too long`);
    return s;
};

const number = (v: unknown, field: string, opts: { required?: boolean; min?: number; allowNegative?: boolean; nonZero?: boolean } = {}): number | undefined => {
    if (v === null || v === undefined || v === '') {
        if (opts.required) throw new InputError(`${field} is required`);
        return undefined;
    }
    const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
    if (!Number.isFinite(n)) throw new InputError(`${field} must be a number`);
    if (!opts.allowNegative && n < (opts.min ?? 0)) throw new InputError(`${field} must be ${opts.min ?? 0} or more`);
    if (opts.nonZero && n === 0) throw new InputError(`${field} cannot be zero`);
    return n;
};

const date = (v: unknown, field: string): Date | undefined => {
    if (v === null || v === undefined || v === '') return undefined;
    const d = new Date(String(v));
    if (Number.isNaN(d.getTime())) throw new InputError(`${field} is not a valid date`);
    return d;
};

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], field: string, fallback?: T): T => {
    if ((v === undefined || v === '') && fallback) return fallback;
    if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T;
    throw new InputError(`${field} is not valid`);
};

const currency = (v: unknown, field = 'Currency'): string => {
    const c = String(v ?? '').trim().toUpperCase();
    if (!CURRENCY_PATTERN.test(c)) throw new InputError(`${field} must be a 3-letter code like USD`);
    return c;
};

const objectId = (v: unknown, field: string): Types.ObjectId => {
    if (typeof v !== 'string' || !Types.ObjectId.isValid(v)) throw new InputError(`${field} is not valid`);
    return new Types.ObjectId(v);
};

const SYMBOL = /^[A-Z0-9][A-Z0-9.&:\-/ ]{0,39}$/;

export type InstrumentInput = {
    assetType: string;
    symbol: string;
    exchange: string;
    currency: string;
    name?: string;
    dataSymbol?: string;
    isin?: string;
    multiplier?: number | string;
};

function parseInstrument(input: InstrumentInput) {
    const symbol = String(input.symbol ?? '').trim().toUpperCase();
    if (!SYMBOL.test(symbol)) throw new InputError('Symbol is not valid');
    const exchange = String(input.exchange ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9_.\- ]{1,20}$/.test(exchange)) throw new InputError('Exchange is required (e.g. NASDAQ, XETRA, LSE)');
    const dataSymbol = text(input.dataSymbol, 'Quote symbol', 40)?.toUpperCase();
    if (dataSymbol && !SYMBOL.test(dataSymbol)) throw new InputError('Quote symbol is not valid');
    const isin = text(input.isin, 'ISIN', 12)?.toUpperCase();
    if (isin && !/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) throw new InputError('ISIN must be 12 characters, e.g. US0378331005');
    return {
        assetType: oneOf<AssetType>(input.assetType, ASSET_TYPES, 'Asset type'),
        symbol,
        exchange,
        currency: currency(input.currency),
        name: text(input.name, 'Name', 160) ?? '',
        dataSymbol,
        isin,
        multiplier: number(input.multiplier, 'Multiplier', { min: 0 }) || 1,
    };
}

// Finds or creates the user's instrument with this identity, and refreshes its descriptive fields.
async function upsertInstrument(userId: string, input: InstrumentInput) {
    const i = parseInstrument(input);
    const db = await connectToDatabase();
    const set: Record<string, unknown> = { name: i.name, multiplier: i.multiplier };
    const unset: Record<string, 1> = {};
    if (i.dataSymbol) set.dataSymbol = i.dataSymbol; else unset.dataSymbol = 1;
    if (i.isin) set.isin = i.isin; else unset.isin = 1;
    return instrumentModel(db).findOneAndUpdate(
        { userId, assetType: i.assetType, symbol: i.symbol, exchange: i.exchange, currency: i.currency },
        { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}), $setOnInsert: { userId, assetType: i.assetType, symbol: i.symbol, exchange: i.exchange, currency: i.currency } },
        { upsert: true, new: true, runValidators: true },
    );
}

async function run(fn: () => Promise<ActionResult>): Promise<ActionResult> {
    try {
        return await fn();
    } catch (e) {
        if (e instanceof InputError) return { ok: false, error: e.message };
        if ((e as { code?: number })?.code === 11000) return { ok: false, error: 'That already exists' };
        if ((e as Error)?.name === 'ValidationError') return { ok: false, error: (e as Error).message };
        if ((e as Error)?.message === 'Unauthorized') return { ok: false, error: 'Please sign in again' };
        console.error('Terminal action failed', e);
        return { ok: false, error: 'Something went wrong. Nothing was saved.' };
    }
}

const refreshTerminal = () => {
    for (const p of ['/command-center', '/portfolio', '/risk', '/watchlist', '/opportunities']) revalidatePath(p);
};

// ---- Positions ----

export type PositionInput = {
    id?: string;
    instrument: InstrumentInput;
    quantity: number | string;
    avgCost: number | string;
    fees?: number | string;
    openedAt?: string;
    plannedStop?: number | string;
    plannedTarget?: number | string;
    manualPrice?: number | string;
    status?: string;
    exitPrice?: number | string;
    closedAt?: string;
    notes?: string;
};

export async function savePosition(input: PositionInput): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const status = oneOf(input.status, ['open', 'closed'] as const, 'Status', 'open');
        const fields = {
            quantity: number(input.quantity, 'Quantity', { required: true, allowNegative: true, nonZero: true })!,
            avgCost: number(input.avgCost, 'Average cost', { required: true })!,
            fees: number(input.fees, 'Fees') ?? 0,
            openedAt: date(input.openedAt, 'Opened'),
            plannedStop: number(input.plannedStop, 'Planned stop'),
            plannedTarget: number(input.plannedTarget, 'Planned target'),
            manualPrice: number(input.manualPrice, 'Manual price'),
            exitPrice: number(input.exitPrice, 'Exit price'),
            closedAt: date(input.closedAt, 'Closed'),
            notes: text(input.notes, 'Notes', 2000),
        };
        if (status === 'closed' && fields.exitPrice === undefined) throw new InputError('A closed position needs an exit price');

        const instrument = await upsertInstrument(userId, input.instrument);
        const db = await connectToDatabase();
        const Position = positionModel(db);

        const set: Record<string, unknown> = { instrumentId: instrument._id, status, quantity: fields.quantity, avgCost: fields.avgCost, fees: fields.fees };
        const unset: Record<string, 1> = {};
        for (const key of ['openedAt', 'plannedStop', 'plannedTarget', 'exitPrice', 'closedAt', 'notes'] as const) {
            if (fields[key] !== undefined) set[key] = fields[key]; else unset[key] = 1;
        }
        if (status === 'closed' && !fields.closedAt) set.closedAt = new Date();

        if (input.id) {
            const existing = await Position.findOne({ _id: objectId(input.id, 'Position'), userId });
            if (!existing) throw new InputError('Position not found');
            if (existing.source !== 'manual') throw new InputError('Broker-imported positions are read-only');
            // A manual mark keeps its own timestamp unless the number changes
            if (fields.manualPrice === undefined) { unset.manualPrice = 1; unset.manualPriceAt = 1; }
            else if (fields.manualPrice !== existing.manualPrice) { set.manualPrice = fields.manualPrice; set.manualPriceAt = new Date(); }
            await Position.updateOne({ _id: existing._id, userId }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { runValidators: true });
            refreshTerminal();
            return { ok: true, id: String(existing._id) };
        }

        const account = await getOrCreateDefaultAccount(userId, db);
        if (fields.manualPrice !== undefined) { set.manualPrice = fields.manualPrice; set.manualPriceAt = new Date(); }
        const created = await Position.create({ userId, accountId: account._id, source: 'manual', ...set });
        refreshTerminal();
        return { ok: true, id: String(created._id) };
    });
}

export async function deletePosition(id: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const res = await positionModel(db).deleteOne({ _id: objectId(id, 'Position'), userId, source: 'manual' });
        if (res.deletedCount === 0) throw new InputError('Position not found');
        refreshTerminal();
        return { ok: true };
    });
}

// ---- Cash ----

export async function saveCash(balances: { currency: string; amount: number | string }[]): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        if (!Array.isArray(balances) || balances.length > 30) throw new InputError('Too many balances');
        const merged = new Map<string, number>();
        for (const b of balances) {
            const c = currency(b.currency);
            if (merged.has(c)) throw new InputError(`${c} is listed twice`);
            merged.set(c, number(b.amount, `${c} amount`, { required: true, allowNegative: true })!);
        }
        const db = await connectToDatabase();
        const account = await getOrCreateDefaultAccount(userId, db);
        await portfolioAccountModel(db).updateOne(
            { _id: account._id, userId },
            { $set: { cash: [...merged].map(([c, amount]) => ({ currency: c, amount })), cashUpdatedAt: new Date() } },
        );
        refreshTerminal();
        return { ok: true };
    });
}

// ---- Plans ----

export type PlanInput = {
    instrument: InstrumentInput;
    status: string;
    entryLow?: number | string;
    entryHigh?: number | string;
    stopLoss?: number | string;
    target?: number | string;
    timeframe?: string;
    thesis?: string;
    markAnalyzed?: boolean;
};

export async function savePlan(input: PlanInput): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const fields = {
            status: oneOf<PlanStatus>(input.status, PLAN_STATUSES, 'Status', 'idea'),
            entryLow: number(input.entryLow, 'Entry low'),
            entryHigh: number(input.entryHigh, 'Entry high'),
            stopLoss: number(input.stopLoss, 'Stop loss'),
            target: number(input.target, 'Target'),
            timeframe: input.timeframe ? oneOf<Timeframe>(input.timeframe, TIMEFRAMES, 'Timeframe') : undefined,
            thesis: text(input.thesis, 'Thesis', 5000),
        };
        if (fields.entryLow !== undefined && fields.entryHigh !== undefined && fields.entryLow > fields.entryHigh) {
            [fields.entryLow, fields.entryHigh] = [fields.entryHigh, fields.entryLow];
        }
        const instrument = await upsertInstrument(userId, input.instrument);
        const db = await connectToDatabase();
        const set: Record<string, unknown> = { status: fields.status, dataSymbol: instrument.dataSymbol };
        const unset: Record<string, 1> = {};
        for (const key of ['entryLow', 'entryHigh', 'stopLoss', 'target', 'timeframe', 'thesis'] as const) {
            if (fields[key] !== undefined) set[key] = fields[key]; else unset[key] = 1;
        }
        if (!instrument.dataSymbol) unset.dataSymbol = 1;
        if (input.markAnalyzed) set.lastAnalysisAt = new Date();
        const plan = await investmentPlanModel(db).findOneAndUpdate(
            { userId, instrumentId: instrument._id },
            { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}), $setOnInsert: { userId, instrumentId: instrument._id } },
            { upsert: true, new: true, runValidators: true },
        );
        refreshTerminal();
        if (instrument.dataSymbol) revalidatePath(`/stocks/${instrument.dataSymbol}`);
        return { ok: true, id: String(plan!._id) };
    });
}

export async function deletePlan(id: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const plan = await investmentPlanModel(db).findOneAndDelete({ _id: objectId(id, 'Plan'), userId });
        if (!plan) throw new InputError('Plan not found');
        refreshTerminal();
        if (plan.dataSymbol) revalidatePath(`/stocks/${plan.dataSymbol}`);
        return { ok: true };
    });
}

// ---- Settings ----

export async function saveTerminalSettings(input: { baseCurrency: string; nearStopPercent: number | string; nearEntryPercent: number | string }): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const nearStopPercent = number(input.nearStopPercent, 'Near-stop threshold', { required: true })!;
        const nearEntryPercent = number(input.nearEntryPercent, 'Near-entry threshold', { required: true })!;
        if (nearStopPercent > 50 || nearEntryPercent > 50) throw new InputError('Thresholds must be 50% or less');
        const db = await connectToDatabase();
        await terminalSettingsModel(db).updateOne(
            { userId },
            { $set: { baseCurrency: currency(input.baseCurrency, 'Base currency'), nearStopPercent, nearEntryPercent }, $setOnInsert: { userId } },
            { upsert: true, runValidators: true },
        );
        refreshTerminal();
        revalidatePath('/settings');
        return { ok: true };
    });
}

export async function saveWatchlistColumns(columns: string[]): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        await terminalSettingsModel(db).updateOne(
            { userId },
            { $set: { watchlistColumns: normalizeColumns(columns) }, $setOnInsert: { userId } },
            { upsert: true },
        );
        revalidatePath('/watchlist');
        return { ok: true };
    });
}
