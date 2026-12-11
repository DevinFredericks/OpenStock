// Analysis runs: build the universe (holdings, open plans, watchlists), fetch history, evaluate, screen, store.
// Read-only towards the broker. One run per user at a time (a lease in JobLock), with progress on the ScreenRun.

import { randomUUID } from 'node:crypto';
import { connectToDatabase } from '@/database/mongoose';
import { analysisSettingsModel, type IAnalysisSettings } from '@/database/models/analysis-settings.model';
import { instrumentModel } from '@/database/models/instrument.model';
import { investmentPlanModel } from '@/database/models/investment-plan.model';
import { jobLockModel } from '@/database/models/job-lock.model';
import { profileAssignmentModel } from '@/database/models/profile-assignment.model';
import { screenRunModel, type IScreenRun } from '@/database/models/screen-run.model';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { watchlistListModel } from '@/database/models/watchlist-list.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { evaluate, type TechnicalEvaluation } from '@/lib/analysis/evaluate';
import { DEFAULT_SCREENING, mergeScreening, runScreens, type ScreeningConfig, type ScreenResult } from '@/lib/analysis/screens';
import { loadBrokerView } from '@/lib/ibkr/view.server';
import { calendarFor } from '@/lib/market-history/calendar';
import { resolveHistoryTarget, type HistorySourcePreference, type HistorySubject } from '@/lib/market-history/resolve';
import { getHistory } from '@/lib/market-history/store.server';
import type { Bar, PriceHistory } from '@/lib/market-history/types';
import type { StrategyProfileData } from '@/lib/strategy/profiles';
import { loadPortfolio, toInstrumentView, type InstrumentView } from '@/lib/terminal/portfolio.server';

export type Trigger = IScreenRun['trigger'];

export type AnalysisSettingsView = {
    historySource: HistorySourcePreference;
    benchmark: string;
    screening: ScreeningConfig;
    schedule: IAnalysisSettings['schedule'];
};

const DEFAULT_SCHEDULE: IAnalysisSettings['schedule'] = { enabled: false, calendar: 'US', preMarketMinutes: 60, intradayEveryMinutes: null, postMarketMinutes: 30 };

export async function getAnalysisSettings(userId: string): Promise<AnalysisSettingsView> {
    const db = await connectToDatabase();
    const s = await analysisSettingsModel(db).findOne({ userId }).lean();
    return {
        historySource: s?.historySource ?? 'auto',
        benchmark: s?.benchmark ?? 'SPY',
        screening: mergeScreening(DEFAULT_SCREENING, s?.screening as never),
        schedule: { ...DEFAULT_SCHEDULE, ...(s?.schedule ?? {}) },
    };
}

// ---- Universe ----

export type UniverseItem = {
    key: string;
    symbol: string;
    name: string;
    instrument: InstrumentView | null; // null: a watchlist symbol with no instrument record
    subject: HistorySubject;
    sources: string[]; // 'holding · <account>', 'plan', 'watchlist', 'list · <name>'
    holding: { positionId: string; accountId: string; accountName: string; quantity: number; avgCost: number; plannedStop: number | null; brokerStops: number[] } | null;
    plan: { id: string; status: string; entryLow: number | null; entryHigh: number | null; stop: number | null; target: number | null; strategyProfileId: string | null } | null;
    watchlists: string[]; // 'starred' or list ids
};

const num = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? n : null);
const OPEN_PLAN_STATUSES = ['idea', 'watching', 'ready', 'active'];

export async function buildUniverse(userId: string, now = new Date()): Promise<{ items: UniverseItem[]; gaps: string[] }> {
    const db = await connectToDatabase();
    const portfolio = await loadPortfolio(userId, now);
    const [broker, plans, starred, lists] = await Promise.all([
        loadBrokerView(userId, portfolio, now, { probe: false }),
        investmentPlanModel(db).find({ userId, status: { $in: OPEN_PLAN_STATUSES } }).sort({ updatedAt: -1 }).lean(),
        watchlistModel(db).find({ userId }, { symbol: 1, company: 1 }).lean(),
        watchlistListModel(db).find({ userId }, { name: 1, symbols: 1 }).lean(),
    ]);
    const gaps: string[] = [];
    const planInstrumentIds = [...new Set(plans.map((p) => String(p.instrumentId)))];
    const planInstruments = await instrumentModel(db).find({ userId, _id: { $in: planInstrumentIds } }).lean();
    const instrumentById = new Map<string, InstrumentView>([
        ...portfolio.open.map((r) => [r.instrument.id, r.instrument] as const),
        ...planInstruments.map((i) => [String(i._id), toInstrumentView(i)] as const),
    ]);
    // Watchlist symbols are data symbols; match them to a known instrument when one exists
    const allInstruments = await instrumentModel(db).find({ userId, dataSymbol: { $exists: true } }).lean();
    const byDataSymbol = new Map<string, InstrumentView>();
    for (const i of allInstruments) if (i.dataSymbol && !byDataSymbol.has(i.dataSymbol)) byDataSymbol.set(i.dataSymbol, toInstrumentView(i));

    const items = new Map<string, UniverseItem>();
    const subjectOf = (i: InstrumentView): HistorySubject => ({ assetType: i.assetType, symbol: i.symbol, exchange: i.exchange, currency: i.currency, dataSymbol: i.dataSymbol, ibkrConid: i.ibkrConid });
    const forInstrument = (i: InstrumentView): UniverseItem => {
        // A holding row is keyed per account; plans and watchlists attach to the first row of the instrument
        const existing = [...items.values()].find((x) => x.instrument?.id === i.id);
        if (existing) return existing;
        const item: UniverseItem = { key: `i:${i.id}`, symbol: i.symbol, name: i.name, instrument: i, subject: subjectOf(i), sources: [], holding: null, plan: null, watchlists: [] };
        items.set(item.key, item);
        return item;
    };

    // Holdings: one row per account so paper and live (or manual) positions are never merged
    for (const r of portfolio.open) {
        const key = `p:${r.id}`;
        const c = broker.coverage[r.id];
        items.set(key, {
            key, symbol: r.instrument.symbol, name: r.instrument.name, instrument: r.instrument, subject: subjectOf(r.instrument),
            sources: [`holding · ${r.accountName}`],
            holding: { positionId: r.id, accountId: r.accountId, accountName: r.accountName, quantity: r.quantity, avgCost: r.avgCost, plannedStop: r.plannedStop, brokerStops: c ? c.coverage.stops.map((s) => s.trigger) : [] },
            plan: null, watchlists: [],
        });
    }
    for (const p of plans) {
        const inst = instrumentById.get(String(p.instrumentId));
        if (!inst) { gaps.push(`plan ${String(p._id)} refers to a missing instrument`); continue; }
        const item = forInstrument(inst);
        if (item.plan) continue; // newest plan wins (sorted by updatedAt desc)
        item.plan = { id: String(p._id), status: p.status, entryLow: num(p.entryLow), entryHigh: num(p.entryHigh), stop: num(p.stopLoss), target: num(p.target), strategyProfileId: p.strategyProfileId ?? null };
        item.sources.push('plan');
    }
    const addWatch = (symbol: string, company: string, tag: string, label: string) => {
        const sym = symbol.toUpperCase();
        const inst = byDataSymbol.get(sym);
        let item: UniverseItem;
        if (inst) item = forInstrument(inst);
        else {
            const key = `w:${sym}`;
            item = items.get(key) ?? { key, symbol: sym, name: company, instrument: null, subject: { assetType: 'stock', symbol: sym, exchange: null, currency: null, dataSymbol: sym, ibkrConid: null }, sources: [], holding: null, plan: null, watchlists: [] };
            items.set(key, item);
        }
        if (!item.watchlists.includes(tag)) { item.watchlists.push(tag); item.sources.push(label); }
    };
    for (const w of starred) addWatch(w.symbol, w.company, 'starred', 'watchlist');
    for (const l of lists) for (const s of l.symbols) addWatch(s.symbol, s.company, String(l._id), `list · ${l.name}`);

    // Plans and watchlists also attach to every holding row of the same instrument
    for (const item of items.values()) {
        if (!item.holding || !item.instrument) continue;
        const base = items.get(`i:${item.instrument.id}`);
        if (base) { item.plan ??= base.plan; item.watchlists = [...new Set([...item.watchlists, ...base.watchlists])]; item.sources = [...new Set([...item.sources, ...base.sources])]; }
    }
    // Drop instrument rows that only duplicate a holding row
    for (const [key, item] of items) {
        if (key.startsWith('i:') && [...items.values()].some((x) => x.holding && x.instrument?.id === item.instrument?.id)) items.delete(key);
    }
    return { items: [...items.values()], gaps };
}

// ---- Rows ----

export type ScreenRow = {
    key: string;
    symbol: string;
    name: string;
    exchange: string | null;
    currency: string | null;
    assetType: string;
    sector: string | null;
    instrumentId: string | null;
    sources: string[];
    watchlists: string[];
    holding: UniverseItem['holding'];
    plan: UniverseItem['plan'];
    profile: { id: string; name: string } | null;
    benchmark: string;
    history: { provider: string | null; providerSymbol: string | null; status: string; lastBarDate: string | null; fetchedAt: string | null; adjustment: string | null; demo: boolean; error: string | null };
    evaluation: TechnicalEvaluation | null;
    screens: ScreenResult | null;
    error: string | null;
};

const MINOR_UNIT_CURRENCIES: Record<string, string> = { GBp: 'pence, 1/100 GBP', GBX: 'pence, 1/100 GBP', ZAc: 'cents, 1/100 ZAR', ILA: 'agorot, 1/100 ILS' };

type ProfileDoc = StrategyProfileData & { _id: unknown };

async function benchmarkBars(symbol: string, cache: Map<string, { bars: Bar[] } | null>, now: Date): Promise<{ symbol: string; bars: Bar[] } | null> {
    if (!cache.has(symbol)) {
        const t = resolveHistoryTarget({ assetType: 'etf', symbol, exchange: null, currency: null, dataSymbol: symbol, ibkrConid: null }, 'yahoo');
        if (!t.ok) cache.set(symbol, null);
        else {
            const h = await getHistory(t, calendarFor(null, { dataSymbol: symbol }), { now });
            cache.set(symbol, h.bars.length ? { bars: h.bars } : null);
        }
    }
    const b = cache.get(symbol);
    return b ? { symbol, bars: b.bars } : null;
}

export async function analyseItem(
    item: UniverseItem,
    o: { settings: AnalysisSettingsView; profile: ProfileDoc | null; benchmarks: Map<string, { bars: Bar[] } | null>; now: Date; force?: boolean },
): Promise<ScreenRow> {
    const benchmark = o.profile?.benchmark ?? o.settings.benchmark;
    const row: ScreenRow = {
        key: item.key, symbol: item.symbol, name: item.name, exchange: item.instrument?.exchange ?? null, currency: item.instrument?.currency ?? null,
        assetType: item.subject.assetType, sector: item.instrument?.sector ?? null, instrumentId: item.instrument?.id ?? null,
        sources: item.sources, watchlists: item.watchlists, holding: item.holding, plan: item.plan,
        profile: o.profile ? { id: String(o.profile._id), name: o.profile.name } : null, benchmark,
        history: { provider: null, providerSymbol: null, status: 'unavailable', lastBarDate: null, fetchedAt: null, adjustment: null, demo: false, error: null },
        evaluation: null, screens: null, error: null,
    };
    const target = resolveHistoryTarget(item.subject, o.settings.historySource);
    if (!target.ok) { row.history.error = target.reason; row.error = target.reason; return row; }
    let h: PriceHistory;
    try {
        h = await getHistory(target, calendarFor(item.subject.exchange, { dataSymbol: item.subject.dataSymbol, assetType: item.subject.assetType }), { now: o.now, force: o.force });
    } catch (e) {
        row.error = `history: ${(e as Error).message}`;
        return row;
    }
    row.history = { provider: h.provider, providerSymbol: h.providerSymbol, status: h.status, lastBarDate: h.lastBarDate, fetchedAt: h.fetchedAt, adjustment: h.adjustment, demo: h.demo, error: h.error };
    row.currency ??= h.currency;
    if (!h.bars.length) { row.error = h.error ?? 'no price history'; return row; }

    const bench = await benchmarkBars(benchmark, o.benchmarks, o.now).catch(() => null);
    const e = evaluate({
        history: h, benchmark: bench,
        plan: item.plan ? { entryLow: item.plan.entryLow, entryHigh: item.plan.entryHigh, stop: item.holding?.plannedStop ?? item.plan.stop, target: item.plan.target } : item.holding?.plannedStop ? { entryLow: null, entryHigh: null, stop: item.holding.plannedStop, target: null } : null,
        position: item.holding ? { quantity: item.holding.quantity, avgCost: item.holding.avgCost } : null,
        brokerStops: item.holding?.brokerStops ?? [],
        now: o.now,
    });
    if (!bench) e.warnings.push(`Benchmark ${benchmark} unavailable: relative strength not computed`);
    if (h.currency && MINOR_UNIT_CURRENCIES[h.currency]) e.warnings.push(`Prices are in ${h.currency} (${MINOR_UNIT_CURRENCIES[h.currency]}), as quoted by the provider; not converted`);
    row.evaluation = e;
    const cfg = mergeScreening(o.settings.screening, o.profile ? { thresholds: o.profile.technical.thresholds, weights: o.profile.technical.weights } : null);
    row.screens = runScreens(e, {
        isHolding: !!item.holding,
        planStatus: item.plan?.status ?? null,
        position: item.holding ? { quantity: item.holding.quantity, avgCost: item.holding.avgCost } : null,
        hasBrokerStop: (item.holding?.brokerStops.length ?? 0) > 0,
        hasPlannedStop: num(item.holding?.plannedStop ?? item.plan?.stop) !== null,
        allowedTrends: o.profile?.technical.allowedTrends ?? null,
        maxAnnualVolatility: o.profile?.technical.maxAnnualVolatility ?? null,
    }, cfg);
    return row;
}

// ---- Locking ----

const LEASE_MS = 10 * 60_000;

export async function acquireLock(name: string, owner: string, now = new Date()): Promise<boolean> {
    const db = await connectToDatabase();
    try {
        const r = await jobLockModel(db).updateOne(
            { _id: name, $or: [{ lockedUntil: { $lt: now } }, { owner }] },
            { $set: { owner, lockedUntil: new Date(now.getTime() + LEASE_MS) } },
            { upsert: true },
        );
        return r.upsertedCount === 1 || r.modifiedCount === 1 || r.matchedCount === 1;
    } catch (e) {
        if ((e as { code?: number }).code === 11000) return false; // held by someone else
        throw e;
    }
}

export async function releaseLock(name: string, owner: string): Promise<void> {
    const db = await connectToDatabase();
    await jobLockModel(db).deleteOne({ _id: name, owner });
}

// ---- Runs ----

export type StartResult = { started: true; runId: string } | { started: false; reason: 'busy' | 'slot_done'; runId: string | null };

// Starts a run and returns once it is registered; the work continues in the background of this server process.
export async function startAnalysisRun(userId: string, trigger: Trigger, opts: { slot?: string | null; force?: boolean; now?: Date; wait?: boolean } = {}): Promise<StartResult> {
    const db = await connectToDatabase();
    const now = opts.now ?? new Date();
    const Runs = screenRunModel(db);
    const lockName = `analysis:${userId}`;
    const owner = randomUUID();
    // Runs left 'running' by a process that stopped (sleep, restart) are closed as interrupted
    await Runs.updateMany({ userId, status: 'running', updatedAt: { $lt: new Date(now.getTime() - LEASE_MS) } }, { $set: { status: 'failed', finishedAt: now }, $push: { failures: 'interrupted: the server stopped before the run finished' } });
    if (opts.slot && (await Runs.exists({ userId, slot: opts.slot }))) return { started: false, reason: 'slot_done', runId: null };
    if (!(await acquireLock(lockName, owner, now))) {
        const running = await Runs.findOne({ userId, status: 'running' }, { _id: 1 }).sort({ startedAt: -1 }).lean();
        return { started: false, reason: 'busy', runId: running ? String(running._id) : null };
    }
    let run;
    try {
        run = await Runs.create({ userId, trigger, slot: opts.slot ?? null, status: 'running', startedAt: now, progress: { done: 0, total: 0 }, counts: {}, failures: [], results: [] });
    } catch (e) {
        await releaseLock(lockName, owner);
        if ((e as { code?: number }).code === 11000) return { started: false, reason: 'slot_done', runId: null };
        throw e;
    }
    const runId = String(run._id);
    const work = executeRun(userId, runId, { owner, lockName, force: opts.force ?? false }).finally(() => releaseLock(lockName, owner));
    if (opts.wait) await work;
    else work.catch((e) => console.error('[analysis] run failed', runId, (e as Error).message));
    return { started: true, runId };
}

async function executeRun(userId: string, runId: string, o: { owner: string; lockName: string; force: boolean }): Promise<void> {
    const db = await connectToDatabase();
    const Runs = screenRunModel(db);
    const now = new Date();
    const failures: string[] = [];
    try {
        const settings = await getAnalysisSettings(userId);
        const { items, gaps } = await buildUniverse(userId, now);
        failures.push(...gaps);
        const [profiles, assignments] = await Promise.all([
            strategyProfileModel(db).find({ userId }).lean(),
            profileAssignmentModel(db).find({ userId, targetType: 'watchlist' }).lean(),
        ]);
        const profileById = new Map(profiles.map((p) => [String(p._id), p as unknown as ProfileDoc]));
        const profileByWatchlist = new Map(assignments.map((a) => [a.targetId, a.profileId]));
        const profileFor = (it: UniverseItem): ProfileDoc | null => {
            const id = it.plan?.strategyProfileId ?? it.watchlists.map((w) => profileByWatchlist.get(w)).find(Boolean) ?? null;
            return id ? profileById.get(id) ?? null : null;
        };
        await Runs.updateOne({ _id: runId }, { $set: { 'progress.total': items.length, config: { screening: settings.screening, historySource: settings.historySource, benchmark: settings.benchmark } } });

        const benchmarks = new Map<string, { bars: Bar[] } | null>();
        const results: ScreenRow[] = [];
        let next = 0;
        const worker = async () => {
            while (next < items.length) {
                const it = items[next++];
                try {
                    results.push(await analyseItem(it, { settings, profile: profileFor(it), benchmarks, now, force: o.force }));
                } catch (e) {
                    failures.push(`${it.symbol}: ${(e as Error).message}`);
                }
                if (results.length % 3 === 0 || results.length === items.length) {
                    await Runs.updateOne({ _id: runId }, { $set: { 'progress.done': results.length } });
                    await acquireLock(o.lockName, o.owner); // renew the lease
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));

        results.sort((a, b) => (b.screens?.score ?? -1) - (a.screens?.score ?? -1) || a.symbol.localeCompare(b.symbol));
        const failed = results.filter((r) => r.error).length + failures.filter((f) => !gaps.includes(f)).length;
        const counts = { instruments: items.length, evaluated: results.filter((r) => r.evaluation).length, ranked: results.filter((r) => r.screens?.rankable).length, hits: results.reduce((a, r) => a + (r.screens?.hits.length ?? 0), 0), failed };
        let contextSnapshotId: string | undefined;
        try {
            const { storeContextSnapshot } = await import('@/lib/terminal/context.server');
            contextSnapshotId = await storeContextSnapshot(userId, { trigger: 'analysis_run', runId, screenRows: results, now: new Date() });
        } catch (e) {
            failures.push(`context snapshot: ${(e as Error).message}`);
        }
        await Runs.updateOne({ _id: runId }, {
            $set: {
                status: failed === 0 ? 'ok' : counts.evaluated > 0 ? 'partial' : 'failed',
                finishedAt: new Date(), results, counts, failures, 'progress.done': items.length, contextSnapshotId,
            },
        });
    } catch (e) {
        failures.push((e as Error).message);
        await Runs.updateOne({ _id: runId }, { $set: { status: 'failed', finishedAt: new Date(), failures } });
    }
}

// ---- Reading ----

export type RunSummary = { id: string; trigger: Trigger; status: IScreenRun['status']; startedAt: string; finishedAt: string | null; progress: { done: number; total: number }; counts: Partial<IScreenRun['counts']>; failures: string[] };

const toSummary = (r: Pick<IScreenRun, 'trigger' | 'status' | 'startedAt' | 'finishedAt' | 'progress' | 'counts' | 'failures'> & { _id: unknown }): RunSummary => ({
    id: String(r._id), trigger: r.trigger, status: r.status, startedAt: new Date(r.startedAt).toISOString(), finishedAt: r.finishedAt ? new Date(r.finishedAt).toISOString() : null,
    progress: r.progress ?? { done: 0, total: 0 }, counts: r.counts ?? {}, failures: r.failures ?? [],
});

export async function listRuns(userId: string, limit = 20): Promise<RunSummary[]> {
    const db = await connectToDatabase();
    const runs = await screenRunModel(db).find({ userId }, { results: 0, config: 0 }).sort({ startedAt: -1 }).limit(limit).lean();
    return runs.map(toSummary);
}

export async function getRun(userId: string, runId?: string | null): Promise<(RunSummary & { results: ScreenRow[]; config: unknown }) | null> {
    const db = await connectToDatabase();
    const Runs = screenRunModel(db);
    const r = runId && /^[a-f0-9]{24}$/.test(runId)
        ? await Runs.findOne({ _id: runId, userId }).lean()
        : await Runs.findOne({ userId, status: { $in: ['ok', 'partial'] } }).sort({ startedAt: -1 }).lean();
    return r ? { ...toSummary(r), results: (r.results ?? []) as ScreenRow[], config: r.config } : null;
}
