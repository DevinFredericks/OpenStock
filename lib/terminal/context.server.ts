// Structured "investment context" for Phase 3 (AI research and briefings). Server only, not exposed to the browser
// or any API route yet. It gathers what the terminal already knows, with freshness and gaps stated explicitly, so
// a model can be given facts rather than guess them. No recommendations are produced here.

import { connectToDatabase } from '@/database/mongoose';
import { watchlistModel } from '@/database/models/watchlist.model';
import { loadBrokerView } from '@/lib/ibkr/view.server';
import { loadOpportunities, loadPortfolio } from '@/lib/terminal/portfolio.server';
import { getDailyCloses, sma } from '@/lib/sma';
import type { DataStatus } from '@/lib/terminal/types';

export type Technicals = { sma20: number | null; sma50: number | null; sma200: number | null; close: number | null; closesUsed: number; source: 'yahoo-daily' };

export type InvestmentContext = {
    schemaVersion: 1;
    generatedAt: string;
    baseCurrency: string;
    freshness: {
        broker: { linked: boolean; dataStatus: 'fresh' | 'stale' | 'never'; lastSuccessAt: string | null; environment: string; demoData: boolean };
        prices: Record<DataStatus, number>;
        fxOldestAt: string | null;
    };
    cash: {
        totalBase: number;
        brokerCashBase: number | null;
        buyingPowerBase: number | null; // includes margin; not cash
        committedToBuysBase: number;
        uncommittedBase: number;
        byAccount: { account: string; source: 'manual' | 'ibkr'; currency: string; amount: number }[];
    };
    positions: {
        symbol: string; exchange: string; currency: string; assetType: string; sector: string | null; source: 'manual' | 'ibkr'; account: string;
        quantity: number; avgCost: number; price: number | null; priceStatus: DataStatus; priceAsOf: string | null; priceSource: string;
        marketValueBase: number | null; unrealizedPnlBase: number | null; weight: number | null;
        plannedStop: number | null; plannedTarget: number | null;
        brokerStop: { status: 'full' | 'partial' | 'none'; coveredQty: number; triggers: number[]; riskToStopBase: number | null } | null;
        earningsDate: string | null;
        technicals: Technicals | null;
    }[];
    pendingOrders: { symbol: string; action: string; orderType: string; role: string; remaining: number | null; limit: number | null; stop: number | null; tif: string | null; conditional: boolean; status: string }[];
    plans: { symbol: string; exchange: string; status: string; entryLow: number | null; entryHigh: number | null; stop: number | null; target: number | null; timeframe: string | null; thesis: string | null; price: number | null; priceStatus: DataStatus; distanceToEntry: number | null; rewardRisk: number | null }[];
    watchlist: string[];
    risk: {
        plannedRiskBase: number; brokerStopRiskBase: number; unprotectedValueBase: number;
        protection: { full: number; partial: number; none: number };
        grossExposure: number | null; netExposure: number | null;
        largest: { key: string; weight: number }[];
        bySector: { key: string; weight: number }[];
        byCurrency: { key: string; weight: number }[];
    };
    gaps: string[]; // what is missing or partial, in plain words
    caveats: string[];
};

export async function buildInvestmentContext(userId: string, opts: { technicals?: boolean; now?: Date } = {}): Promise<InvestmentContext> {
    const now = opts.now ?? new Date();
    const portfolio = await loadPortfolio(userId, now);
    const [broker, plans, watch] = await Promise.all([
        loadBrokerView(userId, portfolio, now, { probe: false }),
        loadOpportunities(userId, portfolio.settings.nearEntryPercent / 100, now),
        connectToDatabase().then((db) => watchlistModel(db).find({ userId }, { symbol: 1 }).lean()),
    ]);
    const s = portfolio.summary;
    const gaps: string[] = [];
    const prices: Record<DataStatus, number> = { realtime: 0, delayed: 0, stale: 0, unavailable: 0 };
    for (const r of portfolio.open) prices[r.price.status]++;

    // Daily SMAs from free Yahoo closes, for stocks/ETFs with a quote symbol. Capped to keep the call bounded.
    const tech = new Map<string, Technicals | null>();
    if (opts.technicals !== false) {
        const symbols = [...new Set(portfolio.open.filter((r) => r.instrument.dataSymbol && ['stock', 'etf'].includes(r.instrument.assetType)).map((r) => r.instrument.dataSymbol!))].slice(0, 25);
        await Promise.all(symbols.map(async (sym) => {
            const d = await getDailyCloses(sym);
            tech.set(sym, d && d.closes.length ? { sma20: sma(d.closes, 20), sma50: sma(d.closes, 50), sma200: sma(d.closes, 200), close: d.closes[d.closes.length - 1], closesUsed: d.closes.length, source: 'yahoo-daily' } : null);
        }));
    }

    if (s.unpriced.length) gaps.push(`${s.unpriced.length} position(s) have no price and are left out of totals`);
    if (s.unconverted.length) gaps.push(`${s.unconverted.length} position(s) have no FX rate to ${portfolio.settings.baseCurrency}`);
    if (broker.status.linkedAccounts.length && broker.status.dataStatus !== 'fresh') gaps.push(`IBKR data is ${broker.status.dataStatus === 'never' ? 'not synced yet' : 'stale (last successful sync is shown)'}`);
    if (broker.totals.committed.unknown.length) gaps.push(`${broker.totals.committed.unknown.length} pending buy order(s) could not be valued`);
    if (broker.earnings === null) gaps.push('Earnings calendar unavailable');
    if (broker.status.linkedAccounts.length && !broker.status.lastFlexImportAt) gaps.push('No IBKR history imported: deposits, dividends and trade-date FX are unknown');

    const weights = (xs: { key: string; weight: number }[]) => xs.slice(0, 8).map(({ key, weight }) => ({ key, weight }));

    return {
        schemaVersion: 1,
        generatedAt: now.toISOString(),
        baseCurrency: portfolio.settings.baseCurrency,
        freshness: {
            broker: { linked: broker.status.linkedAccounts.length > 0, dataStatus: broker.status.dataStatus, lastSuccessAt: broker.status.lastSuccessAt, environment: broker.status.environment, demoData: broker.status.source === 'mock' },
            prices,
            fxOldestAt: portfolio.fxAsOf,
        },
        cash: {
            totalBase: s.cashBase,
            brokerCashBase: broker.totals.brokerCashBase,
            buyingPowerBase: broker.totals.buyingPowerBase,
            committedToBuysBase: broker.totals.committed.committedBase,
            uncommittedBase: broker.totals.uncommittedCashBase,
            byAccount: portfolio.cash.map((c) => ({ account: c.accountName, source: c.source, currency: c.currency, amount: c.amount })),
        },
        positions: portfolio.open.map((r) => {
            const c = broker.coverage[r.id];
            return {
                symbol: r.instrument.symbol, exchange: r.instrument.exchange, currency: r.instrument.currency, assetType: r.instrument.assetType, sector: r.instrument.sector,
                source: r.source, account: r.accountName, quantity: r.quantity, avgCost: r.avgCost,
                price: r.price.price, priceStatus: r.price.status, priceAsOf: r.price.asOf, priceSource: r.price.source,
                marketValueBase: r.base.marketValue, unrealizedPnlBase: r.base.unrealizedPnl, weight: r.weight,
                plannedStop: r.plannedStop, plannedTarget: r.plannedTarget,
                brokerStop: c ? { status: c.coverage.status, coveredQty: c.coverage.coveredQty, triggers: c.coverage.stops.map((x) => x.trigger), riskToStopBase: c.riskToStopBase } : null,
                earningsDate: broker.earnings?.[r.id] ?? null,
                technicals: r.instrument.dataSymbol ? tech.get(r.instrument.dataSymbol) ?? null : null,
            };
        }),
        pendingOrders: broker.orders.map((o) => ({ symbol: o.symbol, action: o.action, orderType: o.orderType, role: o.role, remaining: o.remaining, limit: o.lmtPrice, stop: o.trailStopPrice ?? o.auxPrice, tif: o.tif, conditional: o.hasConditions, status: o.status })),
        plans: plans.map((p) => ({ symbol: p.instrument.symbol, exchange: p.instrument.exchange, status: p.status, entryLow: p.entryLow, entryHigh: p.entryHigh, stop: p.stopLoss, target: p.target, timeframe: p.timeframe, thesis: p.thesis, price: p.price.price, priceStatus: p.price.status, distanceToEntry: p.distanceToEntry, rewardRisk: p.rewardRisk })),
        watchlist: watch.map((w) => w.symbol),
        risk: {
            plannedRiskBase: s.plannedRiskBase,
            brokerStopRiskBase: broker.totals.remainingRiskBase,
            unprotectedValueBase: broker.totals.unprotectedValueBase,
            protection: broker.totals.protection,
            grossExposure: portfolio.exposure.grossOfEquity,
            netExposure: portfolio.exposure.netOfEquity,
            largest: weights(portfolio.byInstrument),
            bySector: weights(broker.bySector),
            byCurrency: weights(portfolio.byCurrency),
        },
        gaps,
        caveats: [
            'Stop-based risk is an estimate, not a guaranteed maximum loss: prices can gap through stops and stop-limit orders may not fill.',
            'Buying power includes margin borrowing capacity and is not cash.',
            'Planned stops and targets are the user\'s own levels, not broker orders.',
        ],
    };
}
