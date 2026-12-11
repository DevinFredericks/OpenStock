// Track record of recommendations. Hypothetical outcomes (what following each recommendation exactly would have
// done, under the rules in outcomes.ts) are kept apart from actual trades (fills the user linked to a decision).
// Uses stored price history only (no network), so evaluating never triggers provider calls.

import { connectToDatabase } from '@/database/mongoose';
import { recommendationModel, type IRecommendation } from '@/database/models/recommendation.model';
import { recommendationDecisionModel } from '@/database/models/recommendation-decision.model';
import { executionModel } from '@/database/models/execution.model';
import { getHistory } from '@/lib/market-history/store.server';
import { resolveHistoryTarget } from '@/lib/market-history/resolve';
import { calendarFor } from '@/lib/market-history/calendar';
import { aggregate, evaluateOutcome, OUTCOME_RULES_VERSION, type Outcome, type OutcomeStats } from '@/lib/research/outcomes';
import { BUYING_ACTIONS } from '@/lib/research/proposal';
import type { Bar, SplitEvent } from '@/lib/market-history/types';

export type PerformanceRow = {
    id: string;
    symbol: string;
    createdAt: string;
    action: string;
    status: string;
    strategy: string;
    environment: string;
    demo: boolean;
    provider: string;
    aiModel: string;
    outcome: Outcome | null; // buying recommendations only
    forwardPct: number | null; // other actions: price change since the recommendation (informational)
    decision: { decision: string; reason: string; at: string } | null;
    actual: { fills: number; avgPrice: number | null; side: string | null } | null;
};

export type PerformanceView = {
    rulesVersion: string;
    horizonBars: number;
    rows: PerformanceRow[];
    hypothetical: { all: OutcomeStats; byStrategy: Record<string, OutcomeStats>; byEnvironment: Record<string, OutcomeStats> };
    excludedDemo: number;
    costs: { slippagePct: number; feePct: number };
};

type Series = { bars: Bar[]; splits: SplitEvent[] } | null;

async function seriesFor(symbol: string, cache: Map<string, Series>): Promise<Series> {
    if (cache.has(symbol)) return cache.get(symbol)!;
    const t = resolveHistoryTarget({ assetType: /-USD$/.test(symbol) ? 'crypto' : 'stock', symbol, exchange: null, currency: null, dataSymbol: symbol, ibkrConid: null }, 'yahoo');
    let s: Series = null;
    if (t.ok) {
        const h = await getHistory(t, calendarFor(null, { dataSymbol: symbol }), { cacheOnly: true }).catch(() => null);
        s = h?.bars.length ? { bars: h.bars, splits: h.splits } : null;
    }
    cache.set(symbol, s);
    return s;
}

const COSTS = { slippagePct: 0.001, feePct: 0.0005 };

function outcomeFor(r: Pick<IRecommendation, 'proposal' | 'createdAt'>, s: Series, bench: Series, horizonBars: number, asOf: string): Outcome | null {
    const p = r.proposal;
    if (!BUYING_ACTIONS.includes(p.action) || p.status === 'rejected' || p.status === 'downgraded') return null;
    return evaluateOutcome({
        createdDate: r.createdAt.toISOString().slice(0, 10), expiresDate: p.expiresAt.slice(0, 10), entryHigh: p.entry.high, entryLow: p.entry.low,
        stop: p.risk.stop, riskMethod: p.risk.method, assumedDrawdown: p.risk.assumedDrawdown, target: p.targets.find((t) => t.price !== null)?.price ?? null,
        horizonBars, bars: s?.bars ?? [], splits: s?.splits ?? [], benchmark: bench?.bars ?? null, asOf, costs: COSTS,
    });
}

export async function loadPerformance(userId: string, o: { horizonBars?: number; includeDemo?: boolean; now?: Date } = {}): Promise<PerformanceView> {
    const db = await connectToDatabase();
    const horizonBars = o.horizonBars ?? 20;
    const asOf = (o.now ?? new Date()).toISOString().slice(0, 10);
    const recs = await recommendationModel(db).find({ userId }).sort({ createdAt: -1 }).limit(500).lean();
    const decisions = await recommendationDecisionModel(db).find({ userId, recommendationId: { $in: recs.map((r) => String(r._id)) } }).sort({ createdAt: -1 }).lean();
    const latestDecision = new Map<string, (typeof decisions)[number]>();
    for (const d of decisions) if (!latestDecision.has(d.recommendationId)) latestDecision.set(d.recommendationId, d);
    const execIds = [...new Set(decisions.flatMap((d) => d.linkedExecutionIds))];
    const execs = execIds.length ? await executionModel(db).find({ userId, execId: { $in: execIds } }, { execId: 1, price: 1, shares: 1, side: 1 }).lean() : [];
    const execById = new Map(execs.map((e) => [e.execId, e]));

    const cache = new Map<string, Series>();
    const bench = await seriesFor('SPY', cache);
    const rows: PerformanceRow[] = [];
    for (const r of recs) {
        const s = await seriesFor(r.symbol, cache);
        const outcome = outcomeFor(r, s, bench, horizonBars, asOf);
        let forwardPct: number | null = null;
        if (!outcome && s?.bars.length && r.proposal.price.value) {
            const lastBar = s.bars[s.bars.length - 1];
            const factor = (s.splits ?? []).filter((x) => x.d > r.createdAt.toISOString().slice(0, 10)).reduce((a, x) => a * x.ratio, 1);
            if (lastBar.d > r.createdAt.toISOString().slice(0, 10)) forwardPct = lastBar.c / (r.proposal.price.value / factor) - 1;
        }
        const d = latestDecision.get(String(r._id));
        const linked = d?.linkedExecutionIds.map((id) => execById.get(id)).filter((x): x is NonNullable<typeof x> => !!x) ?? [];
        const qty = linked.reduce((a, e) => a + e.shares, 0);
        rows.push({
            id: String(r._id), symbol: r.symbol, createdAt: r.createdAt.toISOString(), action: r.proposal.action, status: r.proposal.status, strategy: r.proposal.strategy || 'unspecified',
            environment: r.environment, demo: r.demo, provider: r.provider, aiModel: r.aiModel, outcome, forwardPct,
            decision: d ? { decision: d.decision, reason: d.reason, at: d.createdAt.toISOString() } : null,
            actual: d && linked.length ? { fills: linked.length, avgPrice: qty ? linked.reduce((a, e) => a + e.price * e.shares, 0) / qty : null, side: linked[0].side } : null,
        });
    }
    const counted = rows.filter((x) => x.outcome && (o.includeDemo || !x.demo));
    const group = (key: (x: PerformanceRow) => string) => {
        const g: Record<string, Outcome[]> = {};
        for (const x of counted) (g[key(x)] ??= []).push(x.outcome!);
        return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, aggregate(v)]));
    };
    return {
        rulesVersion: OUTCOME_RULES_VERSION, horizonBars, rows,
        hypothetical: { all: aggregate(counted.map((x) => x.outcome!)), byStrategy: group((x) => x.strategy), byEnvironment: group((x) => x.environment) },
        excludedDemo: rows.filter((x) => x.outcome && x.demo).length, costs: COSTS,
    };
}

// For the validator: is there a demonstrated edge for this strategy? Real (non-demo) recommendations only.
export async function trackRecordFor(userId: string, strategy: string): Promise<{ strategy: string; resolved: number; expectancyR: number | null } | null> {
    if (!strategy.trim()) return null;
    const db = await connectToDatabase();
    const recs = await recommendationModel(db).find({ userId, demo: false, 'proposal.strategy': strategy, 'proposal.action': { $in: BUYING_ACTIONS } }).sort({ createdAt: -1 }).limit(300).lean();
    if (!recs.length) return { strategy, resolved: 0, expectancyR: null };
    const cache = new Map<string, Series>();
    const asOf = new Date().toISOString().slice(0, 10);
    const outs: Outcome[] = [];
    for (const r of recs) { const o = outcomeFor(r, await seriesFor(r.symbol, cache), null, 20, asOf); if (o) outs.push(o); }
    const s = aggregate(outs);
    return { strategy, resolved: s.resolved, expectancyR: s.expectancyR };
}
