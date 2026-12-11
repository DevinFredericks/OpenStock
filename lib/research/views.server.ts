// Read models for the research pages. Scoped to the user; plain JSON for client components.

import { connectToDatabase } from '@/database/mongoose';
import { researchReportModel, type IResearchReport } from '@/database/models/research-report.model';
import { recommendationModel, type IRecommendation } from '@/database/models/recommendation.model';
import { recommendationDecisionModel } from '@/database/models/recommendation-decision.model';
import { aiUsageModel } from '@/database/models/ai-usage.model';
import { monitorModel } from '@/database/models/monitor.model';
import { monitorFindingModel } from '@/database/models/monitor-finding.model';
import { journalEntryModel } from '@/database/models/journal-entry.model';
import type { Evidence, EvidenceGap } from '@/lib/research/evidence';
import type { Proposal } from '@/lib/research/proposal';

export type ReportSummary = { id: string; kind: string; mode: string; title: string; status: string; demo: boolean; depth: string; finishedAt: string; recommendationCount: number; costUsd: number | null; external: boolean; incompleteReason: string | null; headline: string | null };

const summary = (r: IResearchReport): ReportSummary => {
    const b = (r.sections as { briefing?: { executiveSummary?: string } }).briefing;
    return {
        id: String(r._id), kind: r.kind, mode: r.mode, title: r.title, status: r.status, demo: r.demo, depth: r.depth, finishedAt: r.finishedAt.toISOString(),
        recommendationCount: r.recommendationIds.length, costUsd: r.usage?.costUsd ?? null, external: !!r.usage?.external, incompleteReason: r.incompleteReason, headline: b?.executiveSummary?.slice(0, 400) ?? null,
    };
};

export async function listReports(userId: string, kind: 'research' | 'briefing', limit = 30): Promise<ReportSummary[]> {
    const db = await connectToDatabase();
    const rows = await researchReportModel(db).find({ userId, kind }, { evidence: 0, tasks: 0 }).sort({ finishedAt: -1 }).limit(limit).lean<IResearchReport[]>();
    return rows.map(summary);
}

export async function latestBriefing(userId: string): Promise<(ReportSummary & { regime: string | null; actions: { symbol: string; action: string; status: string }[] }) | null> {
    const db = await connectToDatabase();
    const r = await researchReportModel(db).findOne({ userId, kind: 'briefing', status: 'complete' }, { evidence: 0, tasks: 0 }).sort({ finishedAt: -1 }).lean<IResearchReport>();
    if (!r) return null;
    const recs = await recommendationModel(db).find({ _id: { $in: r.recommendationIds } }, { symbol: 1, 'proposal.action': 1, 'proposal.status': 1 }).lean();
    return { ...summary(r), regime: (r.regime as { description?: string } | null)?.description ?? null, actions: recs.map((x) => ({ symbol: x.symbol, action: x.proposal.action, status: x.proposal.status })) };
}

export type RecView = { id: string; symbol: string; createdAt: string; demo: boolean; provider: string; aiModel: string; environment: string; supersedes: string | null; proposal: Proposal; evidence: Evidence[]; decisions: { decision: string; reason: string; at: string }[] };

const recView = (r: IRecommendation, decisions: { recommendationId: string; decision: string; reason: string; createdAt: Date }[]): RecView => ({
    id: String(r._id), symbol: r.symbol, createdAt: r.createdAt.toISOString(), demo: r.demo, provider: r.provider, aiModel: r.aiModel, environment: r.environment, supersedes: r.supersedes,
    proposal: r.proposal, evidence: r.evidence, decisions: decisions.filter((d) => d.recommendationId === String(r._id)).map((d) => ({ decision: d.decision, reason: d.reason, at: d.createdAt.toISOString() })),
});

export type ReportView = ReportSummary & {
    request: Record<string, unknown>;
    promptVersion: string;
    regime: Record<string, unknown> | null;
    evidence: Evidence[];
    gaps: EvidenceGap[];
    tasks: { task: string; symbol: string | null; provider: string; model: string; cached: boolean; demo: boolean; ok: boolean; error: string | null; inputTokens: number; outputTokens: number; costUsd: number | null }[];
    sections: Record<string, unknown>;
    discoveries: IResearchReport['discoveries'];
    flags: string[];
    usage: IResearchReport['usage'];
    recommendations: RecView[];
    previous: { id: string; finishedAt: string; changes: { symbol: string; before: string | null; after: string | null }[] } | null;
};

export async function getReport(userId: string, id: string): Promise<ReportView | null> {
    if (!/^[a-f0-9]{24}$/.test(id)) return null;
    const db = await connectToDatabase();
    const r = await researchReportModel(db).findOne({ _id: id, userId }).lean<IResearchReport>();
    if (!r) return null;
    const recs = await recommendationModel(db).find({ _id: { $in: r.recommendationIds }, userId }).lean<IRecommendation[]>();
    const decisions = await recommendationDecisionModel(db).find({ userId, recommendationId: { $in: r.recommendationIds } }).sort({ createdAt: -1 }).lean();
    let previous: ReportView['previous'] = null;
    if (r.previousReportId) {
        const p = await researchReportModel(db).findOne({ _id: r.previousReportId, userId }, { recommendationIds: 1, finishedAt: 1 }).lean();
        if (p) {
            const prevRecs = await recommendationModel(db).find({ _id: { $in: p.recommendationIds } }, { symbol: 1, 'proposal.action': 1 }).lean();
            const before = new Map(prevRecs.map((x) => [x.symbol, x.proposal.action]));
            const after = new Map(recs.map((x) => [x.symbol, x.proposal.action]));
            const symbols = [...new Set([...before.keys(), ...after.keys()])];
            previous = { id: String(p._id), finishedAt: p.finishedAt.toISOString(), changes: symbols.map((s) => ({ symbol: s, before: before.get(s) ?? null, after: after.get(s) ?? null })).filter((c) => c.before !== c.after) };
        }
    }
    return {
        ...summary(r), request: r.request, promptVersion: r.promptVersion, regime: r.regime, evidence: r.evidence, gaps: r.gaps,
        tasks: r.tasks.map((t) => ({ task: t.task, symbol: t.symbol, provider: t.provider, model: t.model, cached: t.cached, demo: t.demo, ok: t.ok, error: t.error, inputTokens: t.inputTokens, outputTokens: t.outputTokens, costUsd: t.costUsd })),
        sections: r.sections, discoveries: r.discoveries, flags: r.flags, usage: r.usage,
        recommendations: recs.map((x) => recView(x, decisions)).sort((a, b) => a.symbol.localeCompare(b.symbol)), previous,
    };
}

export async function recommendationsFor(userId: string, symbol: string, limit = 10): Promise<RecView[]> {
    const db = await connectToDatabase();
    const recs = await recommendationModel(db).find({ userId, symbol: symbol.toUpperCase() }).sort({ createdAt: -1 }).limit(limit).lean<IRecommendation[]>();
    const decisions = await recommendationDecisionModel(db).find({ userId, recommendationId: { $in: recs.map((r) => String(r._id)) } }).sort({ createdAt: -1 }).lean();
    return recs.map((x) => recView(x, decisions));
}

export type UsageView = {
    todayUsd: number; monthUsd: number; requestsToday: number; unpricedToday: number;
    byModel: { provider: string; model: string; calls: number; inputTokens: number; outputTokens: number; costUsd: number; unpriced: number }[];
    recent: { at: string; task: string; provider: string; model: string; ok: boolean; inputTokens: number | null; outputTokens: number | null; costUsd: number | null; error: string | null; external: boolean }[];
};

export async function usageView(userId: string, now = new Date()): Promise<UsageView> {
    const db = await connectToDatabase();
    const U = aiUsageModel(db);
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const month = await U.find({ userId, at: { $gte: monthStart } }).lean();
    const today = month.filter((u) => u.at >= dayStart);
    const by = new Map<string, UsageView['byModel'][number]>();
    for (const u of month) {
        const k = `${u.provider}|${u.modelId}`;
        const row = by.get(k) ?? { provider: u.provider, model: u.modelId, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpriced: 0 };
        row.calls++; row.inputTokens += u.inputTokens ?? 0; row.outputTokens += u.outputTokens ?? 0; row.costUsd += u.costUsd ?? 0; if (u.external && u.costUsd === null && u.ok) row.unpriced++;
        by.set(k, row);
    }
    const recent = await U.find({ userId }).sort({ at: -1 }).limit(25).lean();
    return {
        todayUsd: today.reduce((a, u) => a + (u.costUsd ?? 0), 0), monthUsd: month.reduce((a, u) => a + (u.costUsd ?? 0), 0), requestsToday: today.length, unpricedToday: today.filter((u) => u.external && u.costUsd === null && u.ok).length,
        byModel: [...by.values()].sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls),
        recent: recent.map((u) => ({ at: u.at.toISOString(), task: u.task, provider: u.provider, model: u.modelId, ok: u.ok, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUsd: u.costUsd, error: u.error, external: u.external })),
    };
}

export async function listMonitors(userId: string) {
    const db = await connectToDatabase();
    const ms = await monitorModel(db).find({ userId }).sort({ createdAt: 1 }).lean();
    const findings = await Promise.all(ms.map((m) => monitorFindingModel(db).findOne({ userId, monitorId: String(m._id) }, { evidence: 0 }).sort({ at: -1 }).lean()));
    return ms.map((m, i) => ({
        id: String(m._id), templateKey: m.templateKey, name: m.name, description: m.description, enabled: m.enabled, symbols: m.symbols, macroSeries: m.macroSeries, keywords: m.keywords,
        thresholds: m.thresholds, sources: m.sources, prompt: m.prompt, schedule: m.schedule, alerts: m.alerts, lastRunAt: m.lastRunAt?.toISOString() ?? null,
        latest: findings[i] ? { at: findings[i]!.at.toISOString(), thresholds: findings[i]!.thresholds, summary: findings[i]!.summary, provider: findings[i]!.provider, demo: findings[i]!.demo, gaps: (findings[i]!.gaps as EvidenceGap[]).slice(0, 8) } : null,
    }));
}
export type MonitorView = Awaited<ReturnType<typeof listMonitors>>[number];

export async function listJournal(userId: string, o: { symbol?: string; kind?: string } = {}) {
    const db = await connectToDatabase();
    const q: Record<string, unknown> = { userId };
    if (o.symbol) q.symbol = o.symbol.toUpperCase();
    if (o.kind) q.kind = o.kind;
    const rows = await journalEntryModel(db).find(q).sort({ createdAt: -1 }).limit(200).lean();
    return rows.map((e) => ({ id: String(e._id), kind: e.kind, title: e.title, body: e.body, symbol: e.symbol, recommendationId: e.recommendationId, decision: e.decision, executionIds: e.executionIds, tags: e.tags, revisions: e.revisions.length, createdAt: e.createdAt.toISOString(), updatedAt: e.updatedAt.toISOString() }));
}
export type JournalView = Awaited<ReturnType<typeof listJournal>>[number];
