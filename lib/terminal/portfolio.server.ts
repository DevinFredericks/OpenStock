// Loads a user's portfolio, prices it, converts it to the base currency and runs the calculations.
// Server only. Every query is filtered by the userId passed in, which callers take from the session.

import { connectToDatabase } from '@/database/mongoose';
import { instrumentModel, type IInstrument } from '@/database/models/instrument.model';
import { portfolioAccountModel, type IPortfolioAccount } from '@/database/models/portfolio-account.model';
import { positionModel } from '@/database/models/position.model';
import { terminalSettingsModel } from '@/database/models/terminal-settings.model';
import { briefingModel } from '@/database/models/briefing.model';
import { investmentPlanModel } from '@/database/models/investment-plan.model';
import { brokerConnectionModel } from '@/database/models/broker-connection.model';
import { classifyPrice } from '@/lib/terminal/freshness';
import {
    allocation,
    attentionReasons,
    convert,
    costBasis,

    distanceToEntry,
    exposure,
    marketValue,
    plannedStopRisk,
    realizedPnl,
    rewardToRisk,
    plannedEntry,
    summarizePortfolio,
    unrealizedPnl,
    type AllocationSlice,
    type AttentionReason,
    type Exposure,
    type PortfolioSummary,
} from '@/lib/terminal/calc';
import { getFxRates, getPricePoints, manualPricePoint, type FxRate } from '@/lib/terminal/market.server';
import { DEFAULT_WATCHLIST_COLUMNS, normalizeColumns, type WatchlistColumnId, type WatchlistPlan } from '@/lib/terminal/watchlist-columns';
import type { AssetType, PricePoint } from '@/lib/terminal/types';

type Db = Awaited<ReturnType<typeof connectToDatabase>>;

export type TerminalSettingsView = {
    baseCurrency: string;
    watchlistColumns: WatchlistColumnId[];
    nearStopPercent: number;
    nearEntryPercent: number;
};

export async function getSettings(userId: string, db?: Db): Promise<TerminalSettingsView> {
    const conn = db ?? (await connectToDatabase());
    const doc = await terminalSettingsModel(conn).findOne({ userId }).lean();
    return {
        baseCurrency: doc?.baseCurrency ?? 'USD',
        watchlistColumns: doc?.watchlistColumns ? normalizeColumns(doc.watchlistColumns) : DEFAULT_WATCHLIST_COLUMNS,
        nearStopPercent: doc?.nearStopPercent ?? 3,
        nearEntryPercent: doc?.nearEntryPercent ?? 5,
    };
}

// The user's default manual account, created on first use. Positions and cash belong to it in Phase 1.
export async function getOrCreateDefaultAccount(userId: string, db?: Db): Promise<IPortfolioAccount> {
    const conn = db ?? (await connectToDatabase());
    const Account = portfolioAccountModel(conn);
    const existing = await Account.findOne({ userId, isDefault: true });
    if (existing) return existing;
    return Account.findOneAndUpdate(
        { userId, name: 'Manual portfolio' },
        { $setOnInsert: { userId, name: 'Manual portfolio', type: 'manual', cash: [], isDefault: true } },
        { upsert: true, new: true },
    ) as Promise<IPortfolioAccount>;
}

export type InstrumentView = {
    id: string;
    assetType: AssetType;
    symbol: string;
    exchange: string;
    currency: string;
    name: string;
    dataSymbol: string | null;
    isin: string | null;
    multiplier: number;
    sector: string | null;
    ibkrConid: number | null;
};

export const toInstrumentView = (i: Pick<IInstrument, 'assetType' | 'symbol' | 'exchange' | 'currency' | 'name' | 'dataSymbol' | 'isin' | 'multiplier'> & { _id: unknown; sector?: string; ibkrConid?: number }): InstrumentView => ({
    id: String(i._id),
    assetType: i.assetType,
    symbol: i.symbol,
    exchange: i.exchange,
    currency: i.currency,
    name: i.name ?? '',
    dataSymbol: i.dataSymbol ?? null,
    isin: i.isin ?? null,
    multiplier: i.multiplier ?? 1,
    sector: i.sector ?? null,
    ibkrConid: i.ibkrConid ?? null,
});

type Money = { costBasis: number; marketValue: number | null; unrealizedPnl: number | null; realizedPnl: number | null; stopRisk: number | null };
type MoneyBase = { [K in keyof Money]: number | null };

export type BrokerFields = {
    accountId: string;
    conid: number;
    marketPrice: number | null;
    unrealizedPnl: number | null;
    realizedPnl: number | null;
    asOf: string;
    source: 'ibkr' | 'mock';
};

export type PositionRow = {
    id: string;
    accountId: string;
    accountName: string;
    broker: BrokerFields | null;
    instrument: InstrumentView;
    source: 'manual' | 'ibkr';
    status: 'open' | 'closed';
    quantity: number;
    avgCost: number;
    fees: number;
    openedAt: string | null;
    plannedStop: number | null;
    plannedTarget: number | null;
    manualPrice: number | null;
    manualPriceAt: string | null;
    exitPrice: number | null;
    closedAt: string | null;
    notes: string | null;
    price: PricePoint;
    fx: FxRate;
    local: Money;
    base: MoneyBase;
    stopBreached: boolean;
    attention: AttentionReason[];
    weight: number | null; // share of gross market value of priced open positions
};

export type CashRow = { accountId: string; accountName: string; source: 'manual' | 'ibkr'; currency: string; amount: number; amountBase: number | null; fx: FxRate };

export type AccountView = { id: string; name: string; type: 'manual' | 'ibkr'; externalId: string | null; isDefault: boolean; cashUpdatedAt: string | null };

export type PortfolioView = {
    settings: TerminalSettingsView;
    accountId: string; // the default manual account
    accounts: AccountView[];
    cash: CashRow[];
    manualCash: { currency: string; amount: number }[];
    cashUpdatedAt: string | null;
    open: PositionRow[];
    closed: PositionRow[];
    summary: PortfolioSummary & { unconvertedCash: string[] };
    byAssetType: AllocationSlice[];
    byCurrency: AllocationSlice[];
    byInstrument: AllocationSlice[];
    exposure: Exposure;
    fxAsOf: string | null;
    fx: Record<string, FxRate>;
    generatedAt: string;
};

const iso = (d?: Date | null) => (d ? new Date(d).toISOString() : null);
const num = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

export async function loadPortfolio(userId: string, now = new Date()): Promise<PortfolioView> {
    const db = await connectToDatabase();
    const [settings, account, conn] = await Promise.all([getSettings(userId, db), getOrCreateDefaultAccount(userId, db), brokerConnectionModel(db).findOne({ userId }).lean()]);
    // Manual accounts, plus IBKR accounts the user has linked. Unlinking hides an account's data without deleting it.
    const linked = new Set(conn?.accountIds ?? []);
    const accounts = (await portfolioAccountModel(db).find({ userId }).sort({ isDefault: -1, createdAt: 1 }).lean())
        .filter((a) => a.type === 'manual' || (a.externalId && linked.has(a.externalId)));
    const accountName = new Map(accounts.map((a) => [String(a._id), a.name]));
    // Manual positions merged into a broker position are history, not holdings: left out so nothing counts twice.
    const positions = await positionModel(db)
        .find({ userId, accountId: { $in: accounts.map((a) => a._id) }, mergedIntoId: { $exists: false } })
        .sort({ status: 1, createdAt: -1 })
        .lean();
    const instruments = await instrumentModel(db).find({ userId, _id: { $in: positions.map((p) => p.instrumentId) } }).lean();
    const byId = new Map(instruments.map((i) => [String(i._id), toInstrumentView(i)]));

    const base = settings.baseCurrency;
    const currencies = [
        ...instruments.map((i) => i.currency),
        ...accounts.flatMap((a) => a.cash.map((c) => c.currency)),
        ...accounts.map((a) => (a.broker as { baseCurrency?: string } | undefined)?.baseCurrency).filter((c): c is string => !!c),
    ];
    const openSymbols = positions
        .filter((p) => p.status === 'open')
        .map((p) => byId.get(String(p.instrumentId))?.dataSymbol)
        .filter((s): s is string => !!s);
    const [fx, prices] = await Promise.all([getFxRates(currencies, base, now), getPricePoints(openSymbols, now)]);
    const noFx: FxRate = { rate: null, asOf: null, status: 'unavailable' };
    const nearStop = settings.nearStopPercent / 100;

    const rows: PositionRow[] = positions.flatMap((p) => {
        const instrument = byId.get(String(p.instrumentId));
        if (!instrument) return []; // instrument deleted out from under it; nothing honest to show
        const m = instrument.multiplier;
        const isOpen = p.status === 'open';
        const manual = num(p.manualPrice) !== null && p.manualPriceAt ? manualPricePoint(p.manualPrice!, p.manualPriceAt, now) : null;
        const feed = instrument.dataSymbol ? prices[instrument.dataSymbol.toUpperCase()] : undefined;
        const b = p.source === 'ibkr' && p.broker ? p.broker : null;
        // IBKR's own mark for broker positions. It is the price at the last sync, so it is never called real-time.
        const brokerPrice: PricePoint | null = b && num(b.marketPrice) !== null
            ? { price: b.marketPrice!, changePercent: null, asOf: iso(b.asOf), source: 'ibkr', status: classifyPrice({ price: b.marketPrice, asOf: b.asOf, source: 'ibkr', now, feedDelayed: true }) }
            : null;
        const usable = (x?: PricePoint | null): x is PricePoint => !!x && x.status !== 'unavailable';
        // Broker positions: IBKR's mark unless the app's feed has a newer price. Manual positions: a live feed price
        // wins over a manual mark; a manual mark beats nothing.
        const price: PricePoint = !isOpen
            ? { price: num(p.exitPrice), changePercent: null, asOf: iso(p.closedAt), source: p.source === 'ibkr' ? 'ibkr' : 'manual', status: 'delayed' }
            : brokerPrice && usable(brokerPrice) && !(usable(feed) && feed.asOf && brokerPrice.asOf && feed.asOf > brokerPrice.asOf && feed.status === 'realtime')
                ? brokerPrice
                : usable(feed) ? feed : manual ?? brokerPrice ?? feed ?? { price: null, changePercent: null, asOf: null, source: 'none', status: 'unavailable' };
        const rate = fx[instrument.currency] ?? noFx;
        const stop = plannedStopRisk(p.quantity, p.avgCost, p.plannedStop, isOpen ? price.price : null, m);

        const local: Money = {
            costBasis: costBasis(p.quantity, p.avgCost, m, isOpen ? p.fees : 0),
            marketValue: isOpen ? marketValue(p.quantity, price.price, m) : null,
            unrealizedPnl: isOpen ? unrealizedPnl(p.quantity, p.avgCost, price.price, m, p.fees) : null,
            realizedPnl: !isOpen && num(p.exitPrice) !== null ? realizedPnl(p.quantity, p.avgCost, p.exitPrice!, m, p.fees) : null,
            stopRisk: isOpen && stop ? stop.riskFromPrice : null,
        };
        const toBase = (v: number | null) => convert(v, rate.rate);
        return [{
            id: String(p._id),
            accountId: String(p.accountId),
            accountName: accountName.get(String(p.accountId)) ?? '',
            broker: b ? {
                accountId: b.accountId,
                conid: b.conid,
                marketPrice: num(b.marketPrice),
                unrealizedPnl: num(b.unrealizedPnl),
                realizedPnl: num(b.realizedPnl),
                asOf: iso(b.asOf)!,
                source: b.source,
            } : null,
            instrument,
            source: p.source,
            status: p.status,
            quantity: p.quantity,
            avgCost: p.avgCost,
            fees: p.fees ?? 0,
            openedAt: iso(p.openedAt),
            plannedStop: num(p.plannedStop),
            plannedTarget: num(p.plannedTarget),
            manualPrice: num(p.manualPrice),
            manualPriceAt: iso(p.manualPriceAt),
            exitPrice: num(p.exitPrice),
            closedAt: iso(p.closedAt),
            notes: p.notes ?? null,
            price,
            fx: rate,
            local,
            base: {
                costBasis: toBase(local.costBasis),
                marketValue: toBase(local.marketValue),
                unrealizedPnl: toBase(local.unrealizedPnl),
                realizedPnl: toBase(local.realizedPnl),
                stopRisk: toBase(local.stopRisk),
            },
            stopBreached: stop?.breached ?? false,
            attention: isOpen
                ? attentionReasons({ quantity: p.quantity, price: price.price, priceStatus: price.status, plannedStop: p.plannedStop, plannedTarget: p.plannedTarget }, nearStop)
                : [],
            weight: null,
        }];
    });

    const open = rows.filter((r) => r.status === 'open');
    const closed = rows.filter((r) => r.status === 'closed');
    const cash: CashRow[] = accounts.flatMap((a) => a.cash.map((c) => {
        const rate = fx[c.currency] ?? noFx;
        return { accountId: String(a._id), accountName: a.name, source: a.type, currency: c.currency, amount: c.amount, amountBase: convert(c.amount, rate.rate), fx: rate };
    }));

    const summary = summarizePortfolio(
        open.map((r) => ({
            id: r.id,
            costBasisBase: r.base.costBasis,
            marketValueBase: r.base.marketValue,
            unrealizedPnlBase: r.base.unrealizedPnl,
            stopRiskBase: r.plannedStop === null ? null : r.base.stopRisk,
        })),
        cash.map((c) => ({ amount: c.amountBase, currency: c.currency })),
        closed.map((r) => r.base.realizedPnl),
    );

    const valued = open.filter((r) => r.base.marketValue !== null);
    const gross = valued.reduce((s, r) => s + Math.abs(r.base.marketValue!), 0);
    for (const r of valued) r.weight = gross ? Math.abs(r.base.marketValue!) / gross : null;

    const fxTimes = Object.values(fx).map((f) => f.asOf).filter((t): t is string => !!t).sort();

    return {
        settings,
        accountId: String(account._id),
        accounts: accounts.map((a) => ({ id: String(a._id), name: a.name, type: a.type, externalId: a.externalId ?? null, isDefault: !!a.isDefault, cashUpdatedAt: iso(a.cashUpdatedAt) })),
        cash,
        manualCash: account.cash.map((c) => ({ currency: c.currency, amount: c.amount })),
        cashUpdatedAt: iso(account.cashUpdatedAt),
        open,
        closed,
        summary,
        byAssetType: allocation(valued.map((r) => ({ key: r.instrument.assetType, value: r.base.marketValue! }))),
        byCurrency: allocation(valued.map((r) => ({ key: r.instrument.currency, value: r.base.marketValue! }))),
        byInstrument: allocation(valued.map((r) => ({ key: `${r.instrument.symbol} · ${r.instrument.exchange}`, value: r.base.marketValue! }))),
        exposure: exposure(valued.map((r) => r.base.marketValue!), summary.totalValueBase),
        fxAsOf: fxTimes[0] ?? null, // the oldest rate used
        fx,
        generatedAt: now.toISOString(),
    };
}

// ---- Plans ----

export type PlanView = WatchlistPlan & { instrument: InstrumentView; dataSymbol: string | null };

type PlanDoc = {
    _id: unknown; status: string; entryLow?: number; entryHigh?: number; stopLoss?: number; target?: number;
    timeframe?: string; thesis?: string; lastAnalysisAt?: Date; dataSymbol?: string; instrumentId: unknown;
};

const toPlan = (p: PlanDoc): WatchlistPlan => ({
    id: String(p._id),
    status: p.status,
    entryLow: num(p.entryLow),
    entryHigh: num(p.entryHigh),
    stopLoss: num(p.stopLoss),
    target: num(p.target),
    timeframe: p.timeframe ?? null,
    thesis: p.thesis ?? null,
    lastAnalysisAt: iso(p.lastAnalysisAt),
});

// Plans keyed by data symbol, for the watchlist. With several instruments on one symbol, the newest plan wins.
export async function getPlansBySymbol(userId: string, symbols: string[]): Promise<Record<string, WatchlistPlan>> {
    if (symbols.length === 0) return {};
    const db = await connectToDatabase();
    const plans = await investmentPlanModel(db)
        .find({ userId, dataSymbol: { $in: symbols.map((s) => s.toUpperCase()) } })
        .sort({ updatedAt: 1 })
        .lean();
    const out: Record<string, WatchlistPlan> = {};
    for (const p of plans) if (p.dataSymbol) out[p.dataSymbol] = toPlan(p as PlanDoc);
    return out;
}

// Every plan on an instrument priced under this symbol, for the stock page.
export async function getPlansForSymbol(userId: string, symbol: string): Promise<PlanView[]> {
    const db = await connectToDatabase();
    const instruments = await instrumentModel(db).find({ userId, dataSymbol: symbol.toUpperCase() }).lean();
    if (instruments.length === 0) return [];
    const plans = await investmentPlanModel(db).find({ userId, instrumentId: { $in: instruments.map((i) => i._id) } }).sort({ updatedAt: -1 }).lean();
    const byId = new Map(instruments.map((i) => [String(i._id), toInstrumentView(i)]));
    return plans.flatMap((p) => {
        const instrument = byId.get(String(p.instrumentId));
        return instrument ? [{ ...toPlan(p as PlanDoc), instrument, dataSymbol: p.dataSymbol ?? null }] : [];
    });
}

export type OpportunityRow = PlanView & { price: PricePoint; distanceToEntry: number | null; rewardRisk: number | null; inRange: boolean };

// Plans still waiting for an entry, with how far the price is from it. Nearest first; unpriced last.
export async function loadOpportunities(userId: string, nearEntryFraction: number, now = new Date()): Promise<OpportunityRow[]> {
    const db = await connectToDatabase();
    const plans = await investmentPlanModel(db).find({ userId, status: { $in: ['idea', 'watching', 'ready'] } }).lean();
    if (plans.length === 0) return [];
    const instruments = await instrumentModel(db).find({ userId, _id: { $in: plans.map((p) => p.instrumentId) } }).lean();
    const byId = new Map(instruments.map((i) => [String(i._id), toInstrumentView(i)]));
    const prices = await getPricePoints(instruments.map((i) => i.dataSymbol).filter((s): s is string => !!s), now);
    const rows = plans.flatMap((p): OpportunityRow[] => {
        const instrument = byId.get(String(p.instrumentId));
        if (!instrument) return [];
        const price = (instrument.dataSymbol && prices[instrument.dataSymbol]) || { price: null, changePercent: null, asOf: null, source: 'none' as const, status: 'unavailable' as const };
        const d = distanceToEntry(price.price, p.entryLow, p.entryHigh);
        return [{
            ...toPlan(p as PlanDoc),
            instrument,
            dataSymbol: p.dataSymbol ?? null,
            price,
            distanceToEntry: d,
            rewardRisk: rewardToRisk(plannedEntry(p.entryLow, p.entryHigh), p.stopLoss, p.target),
            inRange: d !== null && Math.abs(d) <= nearEntryFraction,
        }];
    });
    return rows.sort((a, b) => (a.distanceToEntry === null ? 1 : b.distanceToEntry === null ? -1 : Math.abs(a.distanceToEntry) - Math.abs(b.distanceToEntry)));
}

export type BriefingView = { id: string; title: string; body: string; provider: string | null; model: string | null; generatedAt: string };

export async function getLatestBriefing(userId: string): Promise<BriefingView | null> {
    const db = await connectToDatabase();
    const b = await briefingModel(db).findOne({ userId }).sort({ generatedAt: -1 }).lean();
    if (!b) return null;
    return { id: String(b._id), title: b.title, body: b.body, provider: b.provider ?? null, model: b.aiModel ?? null, generatedAt: new Date(b.generatedAt).toISOString() };
}

