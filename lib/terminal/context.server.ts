// Structured "investment context" for the Phase 4 analyst. Server only, not exposed to the browser or any API
// route. It gathers what the terminal knows, with freshness and gaps stated explicitly, so a model can be given
// facts rather than guess them. No recommendations are produced here.
//
// Schema 2 (Phase 3) adds: account environments, named watchlists, deterministic analysis and screen results per
// instrument (from the latest analysis run), strategy profiles (fundamental criteria explicitly unverified),
// capital deployment mandates, illustrative sizing for open plans, and history freshness. Snapshots are stored
// immutably with a SHA-256 of their content (ContextSnapshot).

import { createHash } from 'node:crypto';
import { connectToDatabase } from '@/database/mongoose';
import { contextSnapshotModel } from '@/database/models/context-snapshot.model';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { watchlistListModel } from '@/database/models/watchlist-list.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { getRun, type ScreenRow } from '@/lib/analysis/run.server';
import { loadDeployment, type Environment } from '@/lib/deploy/mandate.server';
import { sizePosition, type SizingResult } from '@/lib/deploy/sizing';
import { loadBrokerView } from '@/lib/ibkr/view.server';
import { getFxRates } from '@/lib/terminal/market.server';
import { loadOpportunities, loadPortfolio } from '@/lib/terminal/portfolio.server';
import type { DataStatus } from '@/lib/terminal/types';

export const CONTEXT_SCHEMA_VERSION = '2.0';

export type AnalysisEntry = {
    key: string; symbol: string; exchange: string | null; currency: string | null; sources: string[]; profile: string | null; benchmark: string;
    history: ScreenRow['history'];
    price: number | null; priceDate: string | null; trend: string | null;
    sma: { 20: number | null; 50: number | null; 200: number | null } | null;
    rsi14: number | null; macdHistogram: number | null; atrPct: number | null; hv60: number | null; relativeVolume20: number | null;
    fromHigh52w: number | null; relativeStrength63: number | null;
    supports: number[]; resistances: number[];
    plan: { distanceToEntry: number | null; distanceToPlannedStop: number | null; distanceToBrokerStop: number | null; plannedRewardRisk: number | null } | null;
    screens: { score: number | null; notRankedReason: string | null; hits: { id: string; strength: number; detail: string }[]; notEvaluated: { id: string; reason: string }[]; profileFit: { ok: boolean; reasons: string[] } } | null;
    insufficient: { field: string; reason: string }[];
    warnings: string[];
    error: string | null;
};

export type InvestmentContext = {
    schemaVersion: typeof CONTEXT_SCHEMA_VERSION;
    generatedAt: string;
    baseCurrency: string;
    accounts: { id: string; name: string; environment: Environment }[];
    freshness: {
        history: Record<string, number>; // fresh | stale | unavailable
        analysisRun: { id: string; at: string; status: string } | null;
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
        analysisKey: string | null; // entry in `analysis`
    }[];
    pendingOrders: { symbol: string; action: string; orderType: string; role: string; remaining: number | null; limit: number | null; stop: number | null; tif: string | null; conditional: boolean; status: string }[];
    plans: { id: string; symbol: string; exchange: string; status: string; strategyProfileId: string | null; entryLow: number | null; entryHigh: number | null; stop: number | null; target: number | null; timeframe: string | null; thesis: string | null; price: number | null; priceStatus: DataStatus; distanceToEntry: number | null; rewardRisk: number | null }[];
    watchlist: string[];
    watchlists: { id: string; name: string; symbols: string[] }[];
    analysis: AnalysisEntry[];
    profiles: {
        id: string; name: string; templateKey: string | null; timeframe: string; benchmark: string; technical: unknown; constraints: unknown; risk: unknown;
        fundamentalCriteria: { text: string; status: 'unverified' }[]; qualitativeCriteria: { text: string; status: 'unverified' }[];
    }[];
    mandates: {
        id: string; name: string; status: string; environment: string; baseCurrency: string; budget: number; config: unknown;
        purchasesBase: number; committedBase: number; returnedBase: number; remainingBase: number; fundableNowBase: number; exposureBase: number; riskBase: number;
        progress: number; pace: unknown; riskBudgetBase: number | null; violations: string[]; gaps: string[];
    }[];
    sizing: { planId: string; symbol: string; mandate: string | null; result: SizingResult | { supported: false; reason: string } }[];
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

export async function buildInvestmentContext(userId: string, opts: { now?: Date; screenRows?: ScreenRow[]; run?: { id: string; at: string; status: string } | null } = {}): Promise<InvestmentContext> {
    const now = opts.now ?? new Date();
    const db = await connectToDatabase();
    const portfolio = await loadPortfolio(userId, now);
    const broker = await loadBrokerView(userId, portfolio, now, { probe: false });
    const [plans, watch, lists, profiles, deployment, latest] = await Promise.all([
        loadOpportunities(userId, portfolio.settings.nearEntryPercent / 100, now),
        watchlistModel(db).find({ userId }, { symbol: 1 }).lean(),
        watchlistListModel(db).find({ userId }, { name: 1, symbols: 1 }).lean(),
        strategyProfileModel(db).find({ userId }).lean(),
        loadDeployment(userId, now, { portfolio, broker }),
        opts.screenRows ? Promise.resolve(null) : getRun(userId),
    ]);
    const s = portfolio.summary;
    const gaps: string[] = [...deployment.gaps];
    const prices: Record<DataStatus, number> = { realtime: 0, delayed: 0, stale: 0, unavailable: 0 };
    for (const r of portfolio.open) prices[r.price.status]++;

    const rows = opts.screenRows ?? latest?.results ?? [];
    const run = opts.run ?? (latest ? { id: latest.id, at: latest.startedAt, status: latest.status } : null);
    if (!run && !opts.screenRows) gaps.push('No analysis run yet: indicators and screens are missing');
    const history: Record<string, number> = { fresh: 0, stale: 0, unavailable: 0 };
    for (const r of rows) history[r.history.status] = (history[r.history.status] ?? 0) + 1;
    const analysis: AnalysisEntry[] = rows.map((r) => {
        const e = r.evaluation;
        return {
            key: r.key, symbol: r.symbol, exchange: r.exchange, currency: r.currency, sources: r.sources, profile: r.profile?.name ?? null, benchmark: r.benchmark,
            history: r.history,
            price: e?.price.value ?? null, priceDate: e?.price.date ?? null, trend: e?.trend.label ?? null,
            sma: e ? e.sma : null,
            rsi14: e?.rsi14 ?? null, macdHistogram: e?.macd.histogram ?? null, atrPct: e?.atrPct ?? null, hv60: e?.volatility.hv60 ?? null, relativeVolume20: e?.relativeVolume20 ?? null,
            fromHigh52w: e?.range52w.fromHigh ?? null, relativeStrength63: e?.relativeStrength?.r63 ?? null,
            supports: e ? e.levels.supports.map((l) => l.price) : [], resistances: e ? e.levels.resistances.map((l) => l.price) : [],
            plan: e && (r.plan || r.holding) ? { distanceToEntry: e.plan.distanceToEntry, distanceToPlannedStop: e.plan.distanceToPlannedStop, distanceToBrokerStop: e.plan.distanceToBrokerStop, plannedRewardRisk: e.plan.plannedRewardRisk } : null,
            screens: r.screens ? { score: r.screens.score, notRankedReason: r.screens.notRankedReason, hits: r.screens.hits.map((h) => ({ id: h.id, strength: h.strength, detail: h.detail })), notEvaluated: r.screens.notEvaluated, profileFit: r.screens.profileFit } : null,
            insufficient: e?.insufficient ?? [], warnings: e?.warnings ?? [], error: r.error,
        };
    });
    const analysisKeyForPosition = new Map(rows.filter((r) => r.holding).map((r) => [r.holding!.positionId, r.key]));

    // Illustrative sizing: each open plan with entry and stop, against the first active mandate that admits it
    const rowByPlan = new Map(rows.filter((r) => r.plan).map((r) => [r.plan!.id, r]));
    const sizingCurrencies = [...new Set(plans.map((p) => p.instrument.currency))];
    const fxByBase = new Map(await Promise.all([...new Set(deployment.mandates.map((m) => m.config.baseCurrency))].map(async (b) => [b, await getFxRates(sizingCurrencies, b, now)] as const)));
    const sizing: InvestmentContext['sizing'] = [];
    for (const p of plans) {
        const entry = p.entryHigh ?? p.entryLow;
        if (entry === null || p.stopLoss === null) continue;
        const wl = rowByPlan.get(p.id)?.watchlists ?? [];
        const m = deployment.mandates.find((x) => x.status === 'active'
            && (!x.eligibleAssetTypes.length || x.eligibleAssetTypes.includes(p.instrument.assetType))
            && (!x.eligibleWatchlists.length || x.eligibleWatchlists.some((w) => wl.includes(w))));
        if (!m) { sizing.push({ planId: p.id, symbol: p.instrument.symbol, mandate: null, result: { supported: false, reason: 'no active mandate admits this instrument' } }); continue; }
        if (m.result.riskBudgetBase === null) { sizing.push({ planId: p.id, symbol: p.instrument.symbol, mandate: m.name, result: { supported: false, reason: m.result.riskBudgetReason ?? 'no risk budget' } }); continue; }
        sizing.push({
            planId: p.id, symbol: p.instrument.symbol, mandate: m.name,
            result: sizePosition({
                assetType: p.instrument.assetType, direction: p.stopLoss < entry ? 'long' : 'short', entry, stop: p.stopLoss, target: p.target,
                multiplier: p.instrument.multiplier, increment: p.instrument.assetType === 'crypto' ? 0.0001 : 1,
                fxToBase: fxByBase.get(m.config.baseCurrency)?.[p.instrument.currency]?.rate ?? (p.instrument.currency === m.config.baseCurrency ? 1 : null),
                riskBudgetBase: m.result.riskBudgetBase, maxPositionBase: m.config.maxPositionPct !== null ? m.config.maxPositionPct * m.config.budget : null,
                existingExposureBase: m.exposureBySymbol[p.instrument.symbol] ?? 0, availableCapitalBase: Math.min(m.fundableNowBase, Math.max(0, m.result.remainingBase)),
                feePerUnit: 0, feePct: 0, minFee: 0, slippagePct: 0, minRewardRisk: m.config.minRewardRisk,
            }),
        });
    }

    if (s.unpriced.length) gaps.push(`${s.unpriced.length} position(s) have no price and are left out of totals`);
    if (s.unconverted.length) gaps.push(`${s.unconverted.length} position(s) have no FX rate to ${portfolio.settings.baseCurrency}`);
    if (broker.status.linkedAccounts.length && broker.status.dataStatus !== 'fresh') gaps.push(`IBKR data is ${broker.status.dataStatus === 'never' ? 'not synced yet' : 'stale (last successful sync is shown)'}`);
    if (broker.totals.committed.unknown.length) gaps.push(`${broker.totals.committed.unknown.length} pending buy order(s) could not be valued`);
    if (broker.earnings === null) gaps.push('Earnings calendar unavailable');
    if (broker.status.linkedAccounts.length && !broker.status.lastFlexImportAt) gaps.push('No IBKR history imported: deposits, dividends and trade-date FX are unknown');

    const weights = (xs: { key: string; weight: number }[]) => xs.slice(0, 8).map(({ key, weight }) => ({ key, weight }));

    return {
        schemaVersion: CONTEXT_SCHEMA_VERSION,
        generatedAt: now.toISOString(),
        baseCurrency: portfolio.settings.baseCurrency,
        accounts: deployment.accounts,
        freshness: {
            history,
            analysisRun: run,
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
                analysisKey: analysisKeyForPosition.get(r.id) ?? null,
            };
        }),
        pendingOrders: broker.orders.map((o) => ({ symbol: o.symbol, action: o.action, orderType: o.orderType, role: o.role, remaining: o.remaining, limit: o.lmtPrice, stop: o.trailStopPrice ?? o.auxPrice, tif: o.tif, conditional: o.hasConditions, status: o.status })),
        plans: plans.map((p) => ({ id: p.id, symbol: p.instrument.symbol, exchange: p.instrument.exchange, status: p.status, strategyProfileId: rowByPlan.get(p.id)?.plan?.strategyProfileId ?? null, entryLow: p.entryLow, entryHigh: p.entryHigh, stop: p.stopLoss, target: p.target, timeframe: p.timeframe, thesis: p.thesis, price: p.price.price, priceStatus: p.price.status, distanceToEntry: p.distanceToEntry, rewardRisk: p.rewardRisk })),
        watchlist: watch.map((w) => w.symbol),
        watchlists: lists.map((l) => ({ id: String(l._id), name: l.name, symbols: l.symbols.map((x) => x.symbol) })),
        analysis,
        profiles: profiles.map((p) => ({
            id: String(p._id), name: p.name, templateKey: p.templateKey ?? null, timeframe: p.timeframe, benchmark: p.benchmark, technical: p.technical, constraints: p.constraints, risk: p.risk,
            fundamentalCriteria: (p.fundamentalCriteria ?? []).map((text) => ({ text, status: 'unverified' as const })),
            qualitativeCriteria: (p.qualitativeCriteria ?? []).map((text) => ({ text, status: 'unverified' as const })),
        })),
        mandates: deployment.mandates.map((m) => ({
            id: m.id, name: m.name, status: m.status, environment: m.environment, baseCurrency: m.config.baseCurrency, budget: m.config.budget, config: m.config,
            purchasesBase: m.result.purchasesBase, committedBase: m.result.committedBase, returnedBase: m.result.returnedBase, remainingBase: m.result.remainingBase,
            fundableNowBase: m.fundableNowBase, exposureBase: m.result.exposureBase, riskBase: m.result.riskBase, progress: m.result.progress, pace: m.result.pace,
            riskBudgetBase: m.result.riskBudgetBase, violations: m.result.violations, gaps: m.result.gaps,
        })),
        sizing,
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
            'Screen scores are ranking heuristics over technical rules, not probabilities, and say nothing about fundamental value.',
            'Fundamental and qualitative profile criteria are unverified: nothing in this context checks them.',
            'Sizing results are illustrative and use no fees or slippage; no order has been or will be placed.',
            'Price history is split-adjusted, not dividend-adjusted.',
        ],
    };
}

// Stores an immutable snapshot of the context; returns its id.
export async function storeContextSnapshot(userId: string, o: { trigger: string; runId?: string | null; screenRows?: ScreenRow[]; now?: Date }): Promise<string> {
    const now = o.now ?? new Date();
    const context = await buildInvestmentContext(userId, { now, screenRows: o.screenRows, run: o.runId ? { id: o.runId, at: now.toISOString(), status: 'completed' } : undefined });
    const json = JSON.stringify(context);
    const db = await connectToDatabase();
    const doc = await contextSnapshotModel(db).create({
        userId, schemaVersion: CONTEXT_SCHEMA_VERSION, generatedAt: now, trigger: o.trigger, runId: o.runId ?? null,
        sha256: createHash('sha256').update(json).digest('hex'), context: JSON.parse(json),
    });
    return String(doc._id);
}
