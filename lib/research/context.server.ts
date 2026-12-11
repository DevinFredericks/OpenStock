// Everything a research run needs about the user and each instrument, gathered once per run.
// Privacy: what goes to a model is built here from whitelisted fields. Account identifiers, account names, the
// user's name and email never enter evidence; amounts only when the user allows it (AI settings → privacy).

import mongoose from 'mongoose';
import { connectToDatabase } from '@/database/mongoose';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { portfolioAccountModel } from '@/database/models/portfolio-account.model';
import { buildUniverse, analyseItem, getAnalysisSettings, type ScreenRow, type UniverseItem, type AnalysisSettingsView } from '@/lib/analysis/run.server';
import { buildInvestmentContext, type InvestmentContext } from '@/lib/terminal/context.server';
import { loadDeployment, type DeploymentView, type MandateRow } from '@/lib/deploy/mandate.server';
import { getFxRates } from '@/lib/terminal/market.server';
import { makeEvidence, type Evidence, type EvidenceSet } from '@/lib/research/evidence';
import { secEvidence } from '@/lib/research/connectors/sec';
import { companyNews, companyProfile, earningsCalendar } from '@/lib/research/connectors/finnhub';
import { valuation, type Fundamentals } from '@/lib/research/fundamentals';
import type { MandateContext } from '@/lib/research/validate';
import type { Bar } from '@/lib/market-history/types';
import type { StrategyProfileData } from '@/lib/strategy/profiles';
import type { AiSettingsView } from '@/lib/ai/client.server';

export type ProfileView = { id: string | null; name: string | null; riskPerTradePct: number; minRewardRisk: number; requireStop: boolean; maxPositionPct: number | null; assumedDrawdown: number; timeframe: string | null; raw: Partial<StrategyProfileData> | null };
const DEFAULT_PROFILE: ProfileView = { id: null, name: null, riskPerTradePct: 0.005, minRewardRisk: 2, requireStop: false, maxPositionPct: 0.1, assumedDrawdown: 0.25, timeframe: null, raw: null };

export type ResearchContext = {
    userId: string;
    now: Date;
    settings: AiSettingsView;
    analysisSettings: AnalysisSettingsView;
    investment: InvestmentContext;
    deployment: DeploymentView;
    universe: UniverseItem[];
    profiles: Map<string, StrategyProfileData & { _id: unknown }>;
    benchmarks: Map<string, { bars: Bar[] } | null>;
    portfolioValueBase: number | null;
    forbidden: string[];
    environment: string; // paper | live | manual | mixed | none
    portfolioEvidence: Evidence;
};

const MARKET_DATA_PUBLISHER = 'Market Wizards Terminal (computed)';

async function userIdentity(userId: string): Promise<string[]> {
    const db = await connectToDatabase();
    const native = db.connection?.db ?? mongoose.connection.db;
    if (!native) return [];
    const q = mongoose.isValidObjectId(userId) ? { $or: [{ id: userId }, { _id: new mongoose.Types.ObjectId(userId) }] } : { id: userId };
    const u = await native.collection('user').findOne<{ name?: string; email?: string }>(q).catch(() => null);
    return [u?.name, u?.email, u?.email?.split('@')[0]].filter((x): x is string => !!x && x.length >= 4);
}

export async function loadResearchContext(userId: string, settings: AiSettingsView, now = new Date()): Promise<ResearchContext> {
    const db = await connectToDatabase();
    const [investment, analysisSettings, profiles, identity] = await Promise.all([
        buildInvestmentContext(userId, { now }),
        getAnalysisSettings(userId),
        strategyProfileModel(db).find({ userId }).lean(),
        userIdentity(userId),
    ]);
    const deployment = await loadDeployment(userId, now);
    const { items: universe } = await buildUniverse(userId, now);
    const valueBase = investment.positions.reduce((a, p) => a + (p.marketValueBase ?? 0), 0) + investment.cash.totalBase;
    const envs = [...new Set(investment.accounts.map((a) => a.environment))];
    const environment = !envs.length ? 'none' : envs.length === 1 ? envs[0] : 'mixed';

    // Values that must never appear in a request: identifiers and names of accounts, the user's identity.
    const accountIds = await portfolioAccountModel(db).find({ userId }, { externalId: 1, name: 1 }).lean().catch(() => [] as { externalId?: string | null; name?: string }[]);
    const forbidden = [
        ...identity,
        ...investment.accounts.map((a) => a.id),
        ...(accountIds ?? []).flatMap((a) => [a.externalId ?? '', /\d{4,}/.test(a.name ?? '') ? a.name ?? '' : '']),
    ].filter((x) => x && x.length >= 4);

    const share = settings.privacy.shareAmounts;
    const totalValue = valueBase > 0 ? valueBase : null;
    const w = (x: number | null) => (x !== null && totalValue ? +(x / totalValue).toFixed(4) : null);
    const portfolioEvidence = makeEvidence({
        key: `portfolio:${now.toISOString().slice(0, 13)}:${investment.positions.length}`, kind: 'portfolio', title: 'Your portfolio (minimised: no account identifiers)', publisher: MARKET_DATA_PUBLISHER,
        url: null, publishedAt: null, eventDate: now.toISOString().slice(0, 10), retrievedAt: now.toISOString(), cache: 'fresh', structured: true, excerpt: null,
        data: {
            baseCurrency: investment.baseCurrency,
            environment,
            amountsShared: share,
            positions: investment.positions.map((p) => ({
                symbol: p.symbol, assetType: p.assetType, sector: p.sector, currency: p.currency, weight: p.weight,
                unrealizedPct: p.avgCost && p.price ? +(p.price / p.avgCost - 1).toFixed(4) : null, avgCost: p.avgCost, price: p.price, priceStatus: p.priceStatus,
                plannedStop: p.plannedStop, plannedTarget: p.plannedTarget, brokerStop: p.brokerStop ? { coverage: p.brokerStop.status, triggers: p.brokerStop.triggers } : null,
                earningsDate: p.earningsDate, ...(share ? { quantity: p.quantity, marketValueBase: p.marketValueBase } : {}),
            })),
            cash: share ? { totalBase: investment.cash.totalBase, uncommittedBase: investment.cash.uncommittedBase, committedToBuysBase: investment.cash.committedToBuysBase } : { cashWeight: w(investment.cash.totalBase), uncommittedWeight: w(investment.cash.uncommittedBase), pendingBuysWeight: w(investment.cash.committedToBuysBase) },
            pendingOrders: investment.pendingOrders.map((o) => ({ symbol: o.symbol, action: o.action, orderType: o.orderType, role: o.role, limit: o.limit, stop: o.stop, ...(share ? { remaining: o.remaining } : {}) })),
            plans: investment.plans.map((p) => ({ symbol: p.symbol, status: p.status, entryLow: p.entryLow, entryHigh: p.entryHigh, stop: p.stop, target: p.target, timeframe: p.timeframe })),
            mandates: deployment.mandates.filter((m) => m.status === 'active').map((m) => ({ name: m.name, environment: m.environment, progress: +m.result.progress.toFixed(3), committedPct: +m.result.committedPct.toFixed(3), riskBudgetAvailable: m.result.riskBudgetBase !== null, violations: m.result.violations })),
            dataGaps: investment.freshness.broker.demoData ? ['Broker data is DEMO (mock mode)'] : [],
        },
    });
    return {
        userId, now, settings, analysisSettings, investment, deployment, universe,
        profiles: new Map(profiles.map((p) => [String(p._id), p as unknown as StrategyProfileData & { _id: unknown }])),
        benchmarks: new Map(), portfolioValueBase: totalValue, forbidden, environment, portfolioEvidence,
    };
}

export function profileFor(ctx: ResearchContext, id: string | null | undefined): ProfileView {
    const p = id ? ctx.profiles.get(id) : undefined;
    if (!p) return DEFAULT_PROFILE;
    const dd = p.timeframe === 'long_term' ? 0.35 : p.timeframe === 'swing' ? 0.12 : 0.25;
    return { id: String(p._id), name: p.name, riskPerTradePct: p.risk.riskPerTradePct, minRewardRisk: p.risk.minRewardRisk, requireStop: p.risk.requireStop, maxPositionPct: p.constraints.maxPositionPct, assumedDrawdown: dd, timeframe: p.timeframe, raw: p };
}

export function mandateFor(ctx: ResearchContext, symbol: string, assetType: string, watchlists: string[]): { mandate: MandateRow | null; note: string | null } {
    const active = ctx.deployment.mandates.filter((m) => m.status === 'active');
    if (!active.length) return { mandate: null, note: 'No active mandate: sized from the strategy profile and uncommitted cash' };
    const m = active.find((x) => (!x.eligibleAssetTypes.length || x.eligibleAssetTypes.includes(assetType)) && (!x.eligibleWatchlists.length || x.eligibleWatchlists.some((w) => watchlists.includes(w))));
    return m ? { mandate: m, note: null } : { mandate: null, note: `No active mandate admits ${symbol} (${assetType}; check eligible types and watchlists)` };
}

export function mandateContext(m: MandateRow, symbol: string): MandateContext {
    const c = m.config;
    return {
        name: m.name, environment: m.environment, baseCurrency: c.baseCurrency, riskBudgetBase: m.result.riskBudgetBase, riskBudgetReason: m.result.riskBudgetReason,
        maxPositionBase: c.maxPositionPct !== null ? c.maxPositionPct * c.budget : null, availableCapitalBase: Math.min(m.fundableNowBase, Math.max(0, m.result.remainingBase)),
        existingExposureBase: m.exposureBySymbol[symbol] ?? 0, minRewardRisk: c.minRewardRisk, aggregateRiskBase: m.result.riskBase,
        maxAggregateRiskBase: c.maxAggregateRiskPct !== null ? c.maxAggregateRiskPct * c.budget : null, riskUnknown: m.result.riskUnknown, violations: m.result.violations,
    };
}

export async function fxToBase(currency: string | null, base: string, now: Date): Promise<number | null> {
    if (!currency) return null;
    if (currency === base) return 1;
    const r = await getFxRates([currency], base, now).catch(() => ({} as Record<string, { rate: number | null }>));
    return r[currency]?.rate ?? null;
}

// ---- Per-instrument evidence ----

export type AssetBundle = EvidenceSet & {
    symbol: string;
    item: UniverseItem;
    row: ScreenRow;
    technical: Evidence | null;
    fundamentals: Fundamentals | null;
    held: boolean;
};

export function itemFor(ctx: ResearchContext, symbol: string): UniverseItem {
    const sym = symbol.toUpperCase();
    const found = ctx.universe.filter((u) => u.symbol.toUpperCase() === sym);
    const held = found.find((u) => u.holding) ?? found[0];
    if (held) return held;
    const crypto = /-USD$/.test(sym);
    return {
        key: `adhoc:${sym}`, symbol: sym, name: sym, instrument: null, sources: ['research'], holding: null, plan: null, watchlists: [],
        subject: { assetType: crypto ? 'crypto' : 'stock', symbol: sym, exchange: null, currency: null, dataSymbol: sym, ibkrConid: null },
    };
}

function technicalEvidence(row: ScreenRow, now: Date): { technical: Evidence | null; price: Evidence | null } {
    const e = row.evaluation;
    if (!e) return { technical: null, price: null };
    const lv = (xs: { price: number }[]) => xs.map((l) => l.price);
    const technical = makeEvidence({
        key: `tech:${row.symbol}:${e.source.lastBarDate}:${e.version}`, kind: 'technical', title: `${row.symbol} technical evaluation (Phase 3 engine v${e.version})`,
        publisher: `${MARKET_DATA_PUBLISHER} from ${e.source.provider} daily bars${e.source.demo ? ' (DEMO data)' : ''}`, url: null, publishedAt: null, eventDate: e.source.lastBarDate, retrievedAt: e.source.fetchedAt ?? now.toISOString(),
        cache: row.history.status === 'stale' ? 'stale' : 'fresh', structured: true, excerpt: null,
        data: {
            symbol: row.symbol, currency: row.currency, held: !!row.holding, price: e.price.value, priceDate: e.price.date, close: e.close, trend: e.trend.label, trendRule: e.trend.rule,
            sma20: e.sma[20], sma50: e.sma[50], sma200: e.sma[200], ema50: e.ema[50], rsi14: e.rsi14, macdHistogram: e.macd.histogram, atr14: e.atr14, atrPct: e.atrPct,
            hv20: e.volatility.hv20, hv60: e.volatility.hv60, relativeVolume20: e.relativeVolume20,
            high52w: e.range52w.high, low52w: e.range52w.low, fromHigh52w: e.range52w.fromHigh, drawdown3m: e.drawdown.from3mHigh,
            supports: lv(e.levels.supports), resistances: lv(e.levels.resistances), levelMethod: e.levels.method,
            relativeStrength: e.relativeStrength ? { benchmark: e.relativeStrength.benchmark, r63: e.relativeStrength.r63, r126: e.relativeStrength.r126, r252: e.relativeStrength.r252, lineChange21: e.relativeStrength.lineChange21 } : null,
            breakout: e.breakout.brokeOut, plan: row.plan ? { entryLow: row.plan.entryLow, entryHigh: row.plan.entryHigh, stop: row.plan.stop, target: row.plan.target, status: row.plan.status } : null,
            holding: row.holding ? { avgCost: row.holding.avgCost, plannedStop: row.holding.plannedStop, brokerStops: row.holding.brokerStops } : null,
            screens: row.screens ? { score: row.screens.score, hits: row.screens.hits.map((h) => h.id), notRankedReason: row.screens.notRankedReason } : null,
            insufficient: e.insufficient.map((x) => x.field), warnings: e.warnings,
        },
    });
    const price = makeEvidence({
        key: `price:${row.symbol}:${e.price.date}:${e.price.value}`, kind: 'price', title: `${row.symbol} last price`, publisher: `${e.source.provider}${e.source.demo ? ' (DEMO data)' : ''}`, url: null, publishedAt: null,
        eventDate: e.price.date, retrievedAt: e.source.fetchedAt ?? now.toISOString(), cache: row.history.status === 'stale' ? 'stale' : 'fresh', structured: true, excerpt: null,
        data: { price: e.price.value, date: e.price.date, intraday: e.price.intraday, currency: row.currency, provider: e.source.provider, status: row.history.status },
    });
    return { technical, price };
}

const isUsEquity = (row: ScreenRow) => (row.assetType === 'stock') && (!row.currency || row.currency === 'USD');

export async function gatherAsset(ctx: ResearchContext, symbol: string, o: { force?: boolean; withNews?: boolean } = {}): Promise<AssetBundle> {
    const item = itemFor(ctx, symbol);
    const profile = item.plan?.strategyProfileId ? ctx.profiles.get(item.plan.strategyProfileId) ?? null : null;
    const row = await analyseItem(item, { settings: ctx.analysisSettings, profile: profile as never, benchmarks: ctx.benchmarks, now: ctx.now, force: o.force });
    const { technical, price } = technicalEvidence(row, ctx.now);
    const bundle: AssetBundle = { symbol: item.symbol, item, row, technical, fundamentals: null, held: !!item.holding, items: [technical, price].filter((x): x is Evidence => !!x), gaps: [] };
    if (!technical) bundle.gaps.push({ source: 'Price history', topic: `${symbol} technical evaluation`, reason: row.error ?? 'no evaluation' });
    const sym = row.history.providerSymbol ?? item.symbol;
    const jobs: Promise<EvidenceSet>[] = [];
    if (isUsEquity(row)) {
        jobs.push(secEvidence(item.symbol, { force: o.force }).then((s) => {
            bundle.fundamentals = s.fundamentals;
            if (s.fundamentals) {
                const v = valuation(s.fundamentals, row.evaluation?.price.value ?? null);
                const fund = s.items.find((e) => e.kind === 'fundamentals');
                if (fund && fund.data) fund.data = { ...fund.data, valuationAtVerifiedPrice: v, verifiedPrice: row.evaluation?.price.value ?? null };
            }
            return s;
        }));
    } else bundle.gaps.push({ source: 'SEC EDGAR', topic: `${symbol} fundamentals`, reason: row.assetType === 'stock' ? 'not a US-listed company (no free structured filings)' : `not applicable to ${row.assetType}` });
    if (row.assetType === 'stock' || row.assetType === 'etf') {
        jobs.push(companyProfile(sym, { force: o.force }));
        jobs.push(earningsCalendar([sym], { now: ctx.now, force: o.force }));
        if (o.withNews !== false) jobs.push(companyNews(sym, { now: ctx.now, force: o.force }));
    }
    for (const s of await Promise.all(jobs)) { bundle.items.push(...s.items); bundle.gaps.push(...s.gaps); }
    return bundle;
}
