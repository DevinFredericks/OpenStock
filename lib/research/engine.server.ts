// Research engine. Simple, explicit orchestration: gather evidence, run a fixed sequence of single-shot model
// tasks (no tools, no agents), verify citations and figures, validate deterministically, store immutable records.
//
//   asset (quick):          strategist → bear
//   asset (comprehensive):  fundamental, technical, catalyst → strategist → bear   (macro once per run)
//   briefing:               macro, portfolio → per-instrument proposals → discovery → strategist briefing
//
// Every task output is cached by a hash of its exact inputs, so re-running with unchanged data costs nothing.

import { createHash } from 'node:crypto';
import { connectToDatabase } from '@/database/mongoose';
import { researchTaskCacheModel } from '@/database/models/research-task-cache.model';
import { researchReportModel, type TaskRecord } from '@/database/models/research-report.model';
import { recommendationModel } from '@/database/models/recommendation.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { watchlistListModel } from '@/database/models/watchlist-list.model';
import { assignmentFor, callStructured, getAiSettings, type AiSettingsView } from '@/lib/ai/client.server';
import { isExternal, providerEnv } from '@/lib/ai/providers';
import type { Schema } from '@/lib/ai/schema';
import type { TaskId } from '@/lib/ai/tasks';
import type { Evidence, EvidenceGap } from '@/lib/research/evidence';
import { gatherMacro, type MacroBundle } from '@/lib/research/macro.server';
import { marketNews } from '@/lib/research/connectors/finnhub';
import { webSearch } from '@/lib/research/connectors/websearch';
import { loadResearchContext, gatherAsset, profileFor, mandateFor, mandateContext, fxToBase, type ResearchContext, type AssetBundle } from '@/lib/research/context.server';
import { PROMPT_VERSION, QUESTIONS, systemPrompt, userMessage } from '@/lib/research/prompts';
import {
    AnalysisSchema, BearSchema, BriefingSchema, CompareSchema, CustomSchema, DiscoverySchema, StopReviewSchema, StrategistSchema, ThesisSchema,
    type AnalysisOutput, type BearOutput, type BriefingOutput, type StrategistOutput,
} from '@/lib/research/task-schemas';
import { checkIds, isAnchored, levelAnchors, verifyFindings } from '@/lib/research/verify';
import { validateProposal } from '@/lib/research/validate';
import { PROPOSAL_SCHEMA_VERSION, type Proposal } from '@/lib/research/proposal';
import { demoAnalysis, demoBear, demoBriefing, demoCompare, demoCustom, demoDiscovery, demoStopReview, demoStrategist, demoThesis } from '@/lib/research/demo';
import { trackRecordFor } from '@/lib/research/performance.server';
import { discoveryCandidates } from '@/lib/research/discovery.server';
import { monitorFindingsEvidence, runDueMonitors } from '@/lib/research/monitors.server';

export const RESEARCH_MODES = ['asset', 'watchlist', 'portfolio', 'thesis', 'stop_review', 'compare', 'discover', 'custom', 'task'] as const;
export type ResearchMode = (typeof RESEARCH_MODES)[number];
export const BRIEFING_KINDS = ['pre_market', 'intraday', 'post_market', 'weekly', 'crypto_weekend', 'manual'] as const;
export type BriefingKind = (typeof BRIEFING_KINDS)[number];

export type ResearchRequest = {
    mode: ResearchMode;
    symbol?: string;
    symbols?: string[];
    listId?: string; // 'starred' or a named list id
    planId?: string;
    question?: string;
    theme?: string;
    task?: 'fundamental' | 'technical' | 'catalyst' | 'macro';
    depth?: 'quick' | 'comprehensive';
    force?: boolean;
};

export type RunControl = {
    jobId: string | null;
    step: (id: string, status: 'running' | 'done' | 'failed' | 'skipped', detail?: string | null) => Promise<void>;
    log: (level: 'info' | 'warn' | 'error', message: string) => Promise<void>;
    cancelled: () => Promise<boolean>;
};

export class CancelledError extends Error {
    constructor() { super('Cancelled by the user'); this.name = 'CancelledError'; }
}

export const nullControl: RunControl = { jobId: null, step: async () => {}, log: async () => {}, cancelled: async () => false };

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const TASK_TTL_MS = 12 * 3_600_000;

// ---- Task runner: cache, model call, usage ----

class Runner {
    records: TaskRecord[] = [];
    evidence = new Map<string, Evidence>();
    gaps: EvidenceGap[] = [];
    flags: string[] = [];
    failures: string[] = [];
    constructor(public ctx: ResearchContext, public ctl: RunControl, public force: boolean, public depth: 'quick' | 'comprehensive') {}

    add(items: Evidence[], gaps: EvidenceGap[] = []) {
        for (const e of items) this.evidence.set(e.id, e);
        for (const g of gaps) if (!this.gaps.some((x) => x.source === g.source && x.topic === g.topic)) this.gaps.push(g);
        for (const e of items) if (e.injectionSignals?.length) this.flags.push(`Instruction-like text in ${e.publisher}: "${e.title.slice(0, 80)}" (treated as data)`);
    }

    get demo(): boolean { return this.records.length > 0 && this.records.every((r) => r.demo); }

    async checkCancel() { if (await this.ctl.cancelled()) throw new CancelledError(); }

    async run<T>(task: TaskId, symbol: string | null, schema: Schema<T>, schemaName: string, system: string, user: string, demo: () => T, required = true): Promise<T | null> {
        await this.checkCancel();
        const settings = this.ctx.settings;
        const a = assignmentFor(settings, task);
        const provider = a?.provider ?? 'none';
        const model = a?.model ?? '';
        const rec: TaskRecord = { task, symbol, provider, model, cached: false, demo: provider === 'demo', ok: false, error: null, output: null, flags: [], inputTokens: 0, outputTokens: 0, costUsd: 0 };
        this.records.push(rec);
        const db = await connectToDatabase();
        const key = sha([this.ctx.userId, task, PROMPT_VERSION, PROPOSAL_SCHEMA_VERSION, provider, model, system, user].join('\u0000'));
        if (!this.force && provider !== 'demo') {
            const hit = await researchTaskCacheModel(db).findOne({ userId: this.ctx.userId, key, expiresAt: { $gt: new Date() } }).lean();
            const parsed = hit ? schema.parse(hit.output) : null;
            if (parsed?.ok) { Object.assign(rec, { cached: true, ok: true, output: parsed.value, model: hit!.aiModel }); return parsed.value; }
        }
        try {
            const r = await callStructured({ userId: this.ctx.userId, task, jobId: this.ctl.jobId, system, user, schema, schemaName, forbidden: this.ctx.forbidden, demo, settings });
            Object.assign(rec, { ok: true, output: r.value, model: r.meta.model, inputTokens: r.meta.inputTokens, outputTokens: r.meta.outputTokens, costUsd: r.meta.costUsd, demo: r.meta.demo });
            if (!r.meta.demo) await researchTaskCacheModel(db).updateOne({ userId: this.ctx.userId, key }, { $set: { task, output: r.value, provider, aiModel: r.meta.model, createdAt: new Date(), expiresAt: new Date(Date.now() + TASK_TTL_MS) } }, { upsert: true });
            return r.value;
        } catch (e) {
            rec.error = (e as Error).message.slice(0, 500);
            await this.ctl.log('error', `${task}${symbol ? ` ${symbol}` : ''}: ${rec.error}`);
            if (required) this.failures.push(`${task}${symbol ? ` (${symbol})` : ''}: ${rec.error}`);
            return null;
        }
    }

    usage() {
        const live = this.records.filter((r) => !r.cached && r.ok);
        const anyUnpriced = live.some((r) => r.costUsd === null);
        return {
            calls: this.records.filter((r) => !r.cached).length, cachedCalls: this.records.filter((r) => r.cached).length,
            inputTokens: live.reduce((a, r) => a + r.inputTokens, 0), outputTokens: live.reduce((a, r) => a + r.outputTokens, 0),
            costUsd: anyUnpriced ? null : live.reduce((a, r) => a + (r.costUsd ?? 0), 0),
            external: this.records.some((r) => r.provider !== 'demo' && r.provider !== 'none' && isExternal(r.provider as never, providerEnv(r.provider as never))),
        };
    }
}

const today = (ctx: ResearchContext) => ctx.now.toISOString().slice(0, 10);
const principles = (ctx: ResearchContext) => ctx.settings.principles;

function regimeHeader(macro: MacroBundle | null): string {
    if (!macro) return '';
    return `MARKET REGIME (computed by fixed rules ${macro.regime.version}, cite ${macro.regimeEvidence.id}): ${macro.regime.description}. Rules fired: ${macro.regime.rulesFired.join('; ')}. Coverage ${macro.regime.coverage.available}/${macro.regime.coverage.total}.`;
}

// ---- Per-instrument proposal ----

type AssetResult = { proposal: Proposal | null; recommendationId: string | null; analyses: Record<string, AnalysisOutput | null> };

async function analyseAsset(r: Runner, b: AssetBundle, macro: MacroBundle | null, pending: PendingRec[]): Promise<AssetResult> {
    const ctx = r.ctx;
    const sym = b.symbol;
    const evidence = [...b.items, r.ctx.portfolioEvidence, ...(macro ? [macro.regimeEvidence] : [])];
    r.add(evidence, b.gaps);
    const header = `INSTRUMENT: ${sym} (${b.row.name}; ${b.row.assetType}; ${b.row.exchange ?? 'exchange unknown'}; ${b.row.currency ?? 'currency unknown'})${b.held ? ' — currently held' : ''}\n${regimeHeader(macro)}`;
    const analyses: Record<string, AnalysisOutput | null> = { fundamental: null, technical: null, catalyst: null };
    const flags: string[] = [];
    if (r.depth === 'comprehensive') {
        const byKind = (kinds: string[]) => evidence.filter((e) => kinds.includes(e.kind));
        const plan: [keyof typeof analyses, TaskId, Evidence[], string][] = [
            ['fundamental', 'fundamental', byKind(['fundamentals', 'filing', 'profile', 'estimate', 'price']), QUESTIONS.fundamental(sym)],
            ['technical', 'technical', byKind(['technical', 'price', 'macro']), QUESTIONS.technical(sym)],
            ['catalyst', 'catalyst', byKind(['news', 'earnings', 'filing', 'web']), QUESTIONS.catalyst(sym)],
        ];
        for (const [k, task, ev, q] of plan) {
            await r.ctl.step(`${task}:${sym}`, 'running');
            const out = await r.run(task, sym, AnalysisSchema, `${task}_analysis`, systemPrompt(task, principles(ctx)), userMessage({ today: today(ctx), header, evidence: ev, gaps: b.gaps, question: q }), () => demoAnalysis(task, ev), false);
            if (out) {
                const f = verifyFindings(out.findings, r.evidence, `${task} analysis of ${sym}`, flags);
                const risks = verifyFindings(out.risks, r.evidence, `${task} risks for ${sym}`, flags);
                analyses[k] = { ...out, findings: f, risks };
            }
            await r.ctl.step(`${task}:${sym}`, out ? 'done' : 'failed');
        }
    }

    // Strategist: one decision for this instrument
    await r.ctl.step(`strategist:${sym}`, 'running');
    const analysisText = Object.entries(analyses).filter(([, a]) => a).map(([k, a]) => `${k.toUpperCase()} ANALYSIS (verified): ${a!.summary}\n${a!.findings.map((f) => `- [${f.type}] ${f.statement} (${f.evidenceIds.join(', ') || 'uncited'})`).join('\n')}`).join('\n\n');
    const draft = await r.run('strategist', sym, StrategistSchema, 'proposal', systemPrompt('strategist', principles(ctx)), userMessage({ today: today(ctx), header, context: analysisText, evidence, gaps: b.gaps, question: QUESTIONS.strategist(sym, b.held) }), () => demoStrategist(sym, evidence));
    await r.ctl.step(`strategist:${sym}`, draft ? 'done' : 'failed');
    if (!draft) return { proposal: null, recommendationId: null, analyses };

    // Verify the draft's citations and figures
    const where = `proposal for ${sym}`;
    const cleaned: StrategistOutput = {
        ...draft,
        edge: { ...draft.edge, evidenceIds: checkIds(draft.edge.evidenceIds, r.evidence, `${where} (edge)`, flags) },
        entry: { ...draft.entry, evidenceIds: checkIds(draft.entry.evidenceIds, r.evidence, `${where} (entry)`, flags) },
        risk: { ...draft.risk, evidenceIds: checkIds(draft.risk.evidenceIds, r.evidence, `${where} (risk)`, flags) },
        targets: draft.targets.map((t) => ({ ...t, evidenceIds: checkIds(t.evidenceIds, r.evidence, `${where} (target)`, flags) })),
        catalysts: draft.catalysts.map((c) => {
            const ids = checkIds(c.evidenceIds, r.evidence, `${where} (catalyst)`, flags);
            const dated = c.date && !ids.some((id) => JSON.stringify(r.evidence.get(id)).includes(c.date!)) ? null : c.date;
            if (c.date && !dated) flags.push(`Removed the date ${c.date} from catalyst "${c.event.slice(0, 60)}": not in its cited evidence`);
            return { ...c, evidenceIds: ids, date: dated };
        }),
    };
    const findings = verifyFindings(draft.findings, r.evidence, where, flags);

    // Independent bear case: a separate prompt that sees the thesis and the evidence, not the strategist's reasoning
    let bear: BearOutput | null = null;
    if (['initiate', 'increase', 'hold', 'wait_for_entry'].includes(cleaned.action)) {
        await r.ctl.step(`bear:${sym}`, 'running');
        const thesisText = `${cleaned.action.toUpperCase()}: ${cleaned.thesis}\nEdge: ${cleaned.edge.claim || '(none stated)'}\nEntry ${cleaned.entry.low ?? '–'}–${cleaned.entry.high ?? '–'}; risk ${cleaned.risk.method}${cleaned.risk.stop ? ` at ${cleaned.risk.stop}` : ''}; targets ${cleaned.targets.map((t) => t.price ?? '–').join(', ')}`;
        bear = await r.run('bear', sym, BearSchema, 'bear_review', systemPrompt('bear', principles(ctx)), userMessage({ today: today(ctx), header, evidence, gaps: b.gaps, question: QUESTIONS.bear(sym, thesisText) }), () => demoBear(evidence), false);
        if (bear) bear = { ...bear, challenges: bear.challenges.map((c) => ({ ...c, evidenceIds: checkIds(c.evidenceIds, r.evidence, `bear review of ${sym}`, flags) })) };
        await r.ctl.step(`bear:${sym}`, bear ? 'done' : 'failed');
    }

    // Deterministic validation
    const row = b.row;
    const e = row.evaluation;
    const profile = profileFor(ctx, row.plan?.strategyProfileId ?? row.profile?.id ?? null);
    const { mandate, note } = mandateFor(ctx, sym, row.assetType, row.watchlists);
    const base = mandate?.config.baseCurrency ?? ctx.investment.baseCurrency;
    const pos = ctx.investment.positions.filter((p) => p.symbol === sym);
    const db = await connectToDatabase();
    const prior = await recommendationModel(db).find({ userId: ctx.userId, symbol: sym }).sort({ createdAt: -1 }).limit(1).lean();
    const track = await trackRecordFor(ctx.userId, cleaned.strategy).catch(() => null);
    const priceDate = e?.price.date ?? null;
    const proposal = validateProposal({
        now: ctx.now, draft: cleaned, findings, bear, flags, demoAnalysis: r.records.filter((x) => x.symbol === sym).every((x) => x.demo),
        instrument: { symbol: sym, name: row.name, exchange: row.exchange, currency: row.currency, assetType: row.assetType, sector: row.sector, instrumentId: row.instrumentId },
        price: { value: e?.price.value ?? null, date: priceDate, source: row.history.provider, status: row.history.status, ageDays: priceDate ? (ctx.now.getTime() - Date.parse(`${priceDate}T21:00:00Z`)) / 86_400_000 : null, demo: row.history.demo },
        maxPriceAgeDays: row.assetType === 'crypto' ? 2 : 4,
        atr: e?.atr14 ?? null,
        anchors: levelAnchors({ price: e?.price.value ?? null, atr: e?.atr14 ?? null, technical: (b.technical?.data as Record<string, unknown>) ?? null, cited: [...r.evidence.values()].filter((x) => x.kind === 'portfolio') }),
        holding: pos.length ? { quantity: pos.reduce((a, p) => a + p.quantity, 0), avgCost: pos[0].avgCost, valueBase: pos.reduce((a, p) => a + (p.marketValueBase ?? 0), 0), weight: pos.reduce((a, p) => a + (p.weight ?? 0), 0) } : null,
        fxToBase: await fxToBase(row.currency, base, ctx.now), baseCurrency: base, portfolioValueBase: ctx.portfolioValueBase, uncommittedCashBase: ctx.investment.cash.uncommittedBase,
        mandate: mandate ? mandateContext(mandate, sym) : null, mandateNote: note,
        profile: { name: profile.name, riskPerTradePct: profile.riskPerTradePct, minRewardRisk: profile.minRewardRisk, requireStop: profile.requireStop, maxPositionPct: profile.maxPositionPct, assumedDrawdown: profile.assumedDrawdown },
        openRecommendations: prior.map((p) => ({ id: String(p._id), action: p.proposal.action, entryLow: p.proposal.entry.low, entryHigh: p.proposal.entry.high, stop: p.proposal.risk.stop, createdAt: p.createdAt.toISOString(), reviewDate: p.proposal.reviewDate })),
        trackRecord: track, costs: { feePerUnit: 0, feePct: 0, minFee: 0, slippagePct: 0.001 },
        analyses: { fundamental: analyses.fundamental?.summary ?? null, technical: analyses.technical?.summary ?? null, catalysts: analyses.catalyst?.summary ?? null, macro: null },
    });
    r.flags.push(...flags);

    const cited = proposal.evidenceIds.map((id) => r.evidence.get(id)).filter((x): x is Evidence => !!x);
    const strat = r.records.find((x) => x.task === 'strategist' && x.symbol === sym)!;
    pending.push({
        symbol: sym, instrumentId: row.instrumentId, environment: mandate?.environment ?? ctx.environment, proposal,
        evidence: [...new Map([...cited, ...(b.technical ? [b.technical] : [])].map((x) => [x.id, x])).values()],
        marketData: { price: proposal.price, evaluation: e ? { trend: e.trend, sma: e.sma, rsi14: e.rsi14, atr14: e.atr14, levels: e.levels, range52w: e.range52w, version: e.version } : null },
        portfolioContext: { holding: proposal.exposure, uncommittedCashBase: ctx.settings.privacy.shareAmounts ? ctx.investment.cash.uncommittedBase : null, mandate: mandate ? { name: mandate.name, environment: mandate.environment, result: { remainingBase: mandate.result.remainingBase, riskBase: mandate.result.riskBase, riskBudgetBase: mandate.result.riskBudgetBase } } : null, regime: macro?.regime.label ?? null },
        strategyConfig: { profile: profile.raw ? { name: profile.name, risk: profile.raw.risk, constraints: profile.raw.constraints, timeframe: profile.raw.timeframe } : null, mandate: mandate?.config ?? null, minRewardRisk: proposal.rewardRisk.minimum },
        provider: strat.provider, aiModel: strat.model, demo: strat.demo, supersedes: prior[0] ? String(prior[0]._id) : null,
    });
    return { proposal, recommendationId: null, analyses };
}

type PendingRec = {
    symbol: string; instrumentId: string | null; environment: string; proposal: Proposal; evidence: Evidence[];
    marketData: Record<string, unknown>; portfolioContext: Record<string, unknown>; strategyConfig: Record<string, unknown>;
    provider: string; aiModel: string; demo: boolean; supersedes: string | null;
};

async function storeRecommendations(userId: string, jobId: string | null, reportId: string, pending: PendingRec[]): Promise<string[]> {
    const db = await connectToDatabase();
    const ids: string[] = [];
    for (const p of pending) {
        const contentHash = sha(JSON.stringify([userId, reportId, p.symbol, p.proposal]));
        const doc = await recommendationModel(db).create({
            userId, reportId, jobId, symbol: p.symbol, instrumentId: p.instrumentId, environment: p.environment, proposal: p.proposal, evidence: p.evidence,
            marketData: p.marketData, portfolioContext: p.portfolioContext, strategyConfig: p.strategyConfig, provider: p.provider, aiModel: p.aiModel, demo: p.demo,
            promptVersion: PROMPT_VERSION, schemaVersion: PROPOSAL_SCHEMA_VERSION, supersedes: p.supersedes, contentHash, createdAt: new Date(p.proposal.createdAt),
        });
        ids.push(String(doc._id));
    }
    return ids;
}

// ---- Runs ----

async function symbolsForList(userId: string, listId: string | undefined, cap: number): Promise<string[]> {
    const db = await connectToDatabase();
    if (!listId || listId === 'starred') return (await watchlistModel(db).find({ userId }, { symbol: 1 }).lean()).map((w) => w.symbol).slice(0, cap);
    const l = await watchlistListModel(db).findOne({ _id: listId, userId }).lean();
    return (l?.symbols ?? []).map((s) => s.symbol).slice(0, cap);
}

export type RunOutcome = { reportId: string; status: 'complete' | 'incomplete'; title: string };

type ReportDraft = { kind: 'research' | 'briefing'; mode: string; title: string; request: Record<string, unknown>; regime: MacroBundle | null; sections: Record<string, unknown>; discoveries?: { symbol: string; reason: string; evidenceIds: string[]; priority: string }[] };

async function finish(r: Runner, d: ReportDraft, pending: PendingRec[], startedAt: Date): Promise<RunOutcome> {
    const db = await connectToDatabase();
    const reports = researchReportModel(db);
    const previous = await reports.findOne({ userId: r.ctx.userId, kind: d.kind, mode: d.mode, status: 'complete' }).sort({ finishedAt: -1 }).lean();
    const status = r.failures.length ? 'incomplete' : 'complete';
    const id = new (await import('mongoose')).default.Types.ObjectId();
    const recIds = await storeRecommendations(r.ctx.userId, r.ctl.jobId, String(id), pending);
    await reports.create({
        _id: id, userId: r.ctx.userId, jobId: r.ctl.jobId, kind: d.kind, mode: d.mode, title: d.title, request: d.request, status,
        incompleteReason: r.failures.length ? r.failures.join('; ').slice(0, 2000) : null, depth: r.depth, demo: r.demo, promptVersion: PROMPT_VERSION,
        regime: d.regime ? { ...d.regime.regime, evidenceId: d.regime.regimeEvidence.id } : null,
        evidence: [...r.evidence.values()], gaps: r.gaps, tasks: r.records, sections: d.sections, recommendationIds: recIds, discoveries: d.discoveries ?? [],
        flags: [...new Set(r.flags)], usage: r.usage(), contextHash: sha(JSON.stringify(r.ctx.portfolioEvidence.data)), previousReportId: previous ? String(previous._id) : null,
        startedAt, finishedAt: new Date(),
    });
    return { reportId: String(id), status, title: d.title };
}

export async function runResearch(userId: string, req: ResearchRequest, ctl: RunControl = nullControl, o: { now?: Date; settings?: AiSettingsView } = {}): Promise<RunOutcome> {
    const startedAt = new Date();
    const settings = o.settings ?? (await getAiSettings(userId));
    await ctl.step('context', 'running');
    const ctx = await loadResearchContext(userId, settings, o.now ?? new Date());
    await ctl.step('context', 'done');
    const depth = req.depth ?? settings.depth;
    const r = new Runner(ctx, ctl, !!req.force, depth);
    const pending: PendingRec[] = [];
    const cap = settings.preferences.maxInstrumentsPerRun;

    const needsMacro = ['asset', 'watchlist', 'portfolio', 'compare', 'discover', 'custom'].includes(req.mode) || req.task === 'macro';
    let macro: MacroBundle | null = null;
    if (needsMacro) {
        await ctl.step('macro_data', 'running');
        macro = await gatherMacro({ now: ctx.now, force: req.force });
        r.add(macro.items, macro.gaps);
        await ctl.step('macro_data', 'done', macro.regime.description);
    }

    const sections: Record<string, unknown> = {};
    let title = '';
    let discoveries: ReportDraft['discoveries'];

    const runAssets = async (symbols: string[]) => {
        const results: Record<string, { proposal: Proposal | null; analyses: Record<string, AnalysisOutput | null> }> = {};
        for (const s of symbols) {
            await r.checkCancel();
            await ctl.step(`evidence:${s}`, 'running');
            const b = await gatherAsset(ctx, s, { force: req.force });
            await ctl.step(`evidence:${s}`, 'done', `${b.items.length} item(s), ${b.gaps.length} gap(s)`);
            const res = await analyseAsset(r, b, macro, pending);
            results[s] = { proposal: res.proposal, analyses: res.analyses };
        }
        return results;
    };

    switch (req.mode) {
        case 'asset': {
            const s = (req.symbol ?? '').toUpperCase();
            title = `Research: ${s}`;
            if (depth === 'comprehensive' && macro) sections.macro = await macroTask(r, macro);
            sections.assets = await runAssets([s]);
            break;
        }
        case 'watchlist': {
            const syms = await symbolsForList(userId, req.listId, cap);
            title = `Watchlist research (${syms.length})`;
            sections.assets = await runAssets(syms);
            break;
        }
        case 'portfolio': {
            title = 'Portfolio review';
            if (macro) sections.macro = await macroTask(r, macro);
            sections.portfolio = await portfolioTask(r, macro);
            const held = [...new Set(ctx.investment.positions.map((p) => p.symbol))].slice(0, cap);
            sections.assets = await runAssets(held);
            break;
        }
        case 'compare': {
            const syms = (req.symbols ?? []).map((s) => s.toUpperCase()).slice(0, 6);
            title = `Compare: ${syms.join(', ')}`;
            const bundles: AssetBundle[] = [];
            for (const s of syms) { const b = await gatherAsset(ctx, s, { force: req.force }); r.add(b.items, b.gaps); bundles.push(b); }
            const ev = [...bundles.flatMap((b) => b.items), ...(macro ? [macro.regimeEvidence] : []), ctx.portfolioEvidence];
            const out = await r.run('strategist', null, CompareSchema, 'comparison', systemPrompt('strategist', principles(ctx)), userMessage({ today: today(ctx), header: regimeHeader(macro), evidence: ev, gaps: r.gaps, question: QUESTIONS.compare(syms) }), () => demoCompare(syms));
            if (out) {
                const flags: string[] = [];
                sections.compare = { ...out, ranking: out.ranking.filter((x) => syms.includes(x.symbol.toUpperCase()) || x.symbol.toLowerCase() === 'none').map((x) => ({ ...x, evidenceIds: checkIds(x.evidenceIds, r.evidence, 'comparison', flags) })), findings: verifyFindings(out.findings, r.evidence, 'comparison', flags) };
                r.flags.push(...flags);
            }
            break;
        }
        case 'thesis': {
            const plan = ctx.investment.plans.find((p) => p.id === req.planId);
            if (!plan) throw new Error('Plan not found');
            title = `Thesis review: ${plan.symbol}`;
            const b = await gatherAsset(ctx, plan.symbol, { force: req.force });
            r.add([...b.items, ctx.portfolioEvidence], b.gaps);
            const out = await r.run('strategist', plan.symbol, ThesisSchema, 'thesis_review', systemPrompt('strategist', principles(ctx)), userMessage({ today: today(ctx), header: `INSTRUMENT: ${plan.symbol}`, evidence: [...b.items, ctx.portfolioEvidence], gaps: b.gaps, question: QUESTIONS.thesis(plan.symbol, plan.thesis || '(no thesis written)') }), () => demoThesis());
            if (out) { const flags: string[] = []; sections.thesis = { ...out, planId: plan.id, symbol: plan.symbol, thesisText: plan.thesis, findings: verifyFindings(out.findings, r.evidence, 'thesis review', flags) }; r.flags.push(...flags); }
            break;
        }
        case 'stop_review': {
            const s = (req.symbol ?? '').toUpperCase();
            title = `Stop review: ${s}`;
            const b = await gatherAsset(ctx, s, { force: req.force, withNews: true });
            r.add([...b.items, ctx.portfolioEvidence], b.gaps);
            const out = await r.run('strategist', s, StopReviewSchema, 'stop_review', systemPrompt('strategist', principles(ctx)), userMessage({ today: today(ctx), header: `INSTRUMENT: ${s}${b.held ? ' — held' : ' — not held'}`, evidence: [...b.items, ctx.portfolioEvidence], gaps: b.gaps, question: QUESTIONS.stopReview(s) }), () => demoStopReview(b.items));
            if (out) sections.stopReview = reviewStop(r, b, out);
            break;
        }
        case 'discover': {
            title = req.theme ? `Discovery: ${req.theme}` : 'Opportunity discovery';
            const c = await discoveryCandidates(ctx, { theme: req.theme ?? null, force: req.force });
            r.add(c.items, c.gaps);
            sections.screened = c.screened;
            const out = await r.run('discovery', null, DiscoverySchema, 'discovery', systemPrompt('discovery', principles(ctx)), userMessage({ today: today(ctx), header: regimeHeader(macro), evidence: [...c.items, ...(macro ? [macro.regimeEvidence] : [])], gaps: c.gaps, question: QUESTIONS.discovery(req.theme ?? null) }), () => demoDiscovery(c.screened.filter((x) => x.eligible).map((x) => ({ symbol: x.symbol, evidenceId: x.evidenceId!, score: x.score }))));
            if (out) discoveries = filterDiscoveries(r, out, c.screened);
            break;
        }
        case 'custom': {
            const q = (req.question ?? '').trim().slice(0, 2000);
            title = `Question: ${q.slice(0, 80)}`;
            const syms = (req.symbols ?? []).map((s) => s.toUpperCase()).slice(0, 4);
            const ev: Evidence[] = [ctx.portfolioEvidence, ...(macro ? [macro.regimeEvidence, ...macro.items.slice(0, 20)] : [])];
            for (const s of syms) { const b = await gatherAsset(ctx, s, { force: req.force }); ev.push(...b.items); r.add(b.items, b.gaps); }
            if (settings.data.webSearch !== 'none') { const w = await webSearch(settings.data.webSearch, q, { force: req.force }); ev.push(...w.items); r.add(w.items, w.gaps); }
            r.add([ctx.portfolioEvidence]);
            const out = await r.run('custom', null, CustomSchema, 'answer', systemPrompt('custom', principles(ctx)), userMessage({ today: today(ctx), header: regimeHeader(macro), evidence: ev, gaps: r.gaps, question: q }), () => demoCustom(q, ev));
            if (out) { const flags: string[] = []; sections.custom = { question: q, ...out, findings: verifyFindings(out.findings, r.evidence, 'answer', flags) }; r.flags.push(...flags); }
            break;
        }
        case 'task': {
            const s = (req.symbol ?? '').toUpperCase();
            const t = req.task ?? 'fundamental';
            title = `${t[0].toUpperCase()}${t.slice(1)} deep dive${s ? `: ${s}` : ''}`;
            r.force = true;
            if (t === 'macro') { if (macro) sections.macro = await macroTask(r, macro); break; }
            const b = await gatherAsset(ctx, s, { force: true });
            r.add(b.items, b.gaps);
            const kinds = t === 'fundamental' ? ['fundamentals', 'filing', 'profile', 'estimate', 'price'] : t === 'technical' ? ['technical', 'price'] : ['news', 'earnings', 'filing', 'web'];
            const ev = b.items.filter((e) => kinds.includes(e.kind));
            const out = await r.run(t, s, AnalysisSchema, `${t}_analysis`, systemPrompt(t, principles(ctx), 'Depth: comprehensive. Be thorough and specific.'), userMessage({ today: today(ctx), header: `INSTRUMENT: ${s}`, evidence: ev, gaps: b.gaps, question: (QUESTIONS[t] as (x: string) => string)(s) }), () => demoAnalysis(t, ev));
            if (out) { const flags: string[] = []; sections.task = { task: t, symbol: s, ...out, findings: verifyFindings(out.findings, r.evidence, `${t} deep dive`, flags), risks: verifyFindings(out.risks, r.evidence, `${t} deep dive`, flags) }; r.flags.push(...flags); }
            break;
        }
    }
    if (!title) title = 'Research';
    return finish(r, { kind: 'research', mode: req.mode, title, request: { ...req }, regime: macro, sections, discoveries }, pending, startedAt);
}

async function macroTask(r: Runner, macro: MacroBundle) {
    const ctx = r.ctx;
    await r.ctl.step('macro', 'running');
    const out = await r.run('macro', null, AnalysisSchema, 'macro_analysis', systemPrompt('macro', principles(ctx)), userMessage({ today: today(ctx), header: regimeHeader(macro), evidence: macro.items, gaps: macro.gaps, question: QUESTIONS.macro() }), () => demoAnalysis('macro', macro.items));
    await r.ctl.step('macro', out ? 'done' : 'failed');
    if (!out) return null;
    const flags: string[] = [];
    const v = { ...out, findings: verifyFindings(out.findings, r.evidence, 'macro analysis', flags), risks: verifyFindings(out.risks, r.evidence, 'macro risks', flags) };
    r.flags.push(...flags);
    return v;
}

async function portfolioTask(r: Runner, macro: MacroBundle | null) {
    const ctx = r.ctx;
    await r.ctl.step('portfolio', 'running');
    const ev = [ctx.portfolioEvidence, ...(macro ? [macro.regimeEvidence] : [])];
    r.add(ev);
    const out = await r.run('portfolio', null, AnalysisSchema, 'portfolio_review', systemPrompt('portfolio', principles(ctx)), userMessage({ today: today(ctx), header: regimeHeader(macro), evidence: ev, gaps: r.gaps, question: QUESTIONS.portfolio() }), () => demoAnalysis('portfolio', ev));
    await r.ctl.step('portfolio', out ? 'done' : 'failed');
    if (!out) return null;
    const flags: string[] = [];
    const v = { ...out, findings: verifyFindings(out.findings, r.evidence, 'portfolio review', flags), risks: verifyFindings(out.risks, r.evidence, 'portfolio risks', flags) };
    r.flags.push(...flags);
    return v;
}

function reviewStop(r: Runner, b: AssetBundle, out: import('@/lib/research/task-schemas').StopReviewOutput) {
    const flags: string[] = [];
    const e = b.row.evaluation;
    const current = b.row.holding?.brokerStops?.length ? Math.max(...b.row.holding.brokerStops) : b.row.holding?.plannedStop ?? null;
    let suggested = out.suggestedStop;
    const anchors = levelAnchors({ price: e?.price.value ?? null, atr: e?.atr14 ?? null, technical: (b.technical?.data as Record<string, unknown>) ?? null, cited: [] });
    if (suggested !== null && current !== null && suggested < current) { flags.push(`Suggested stop ${suggested} is below the current stop ${current}: widening a stop is not proposed`); suggested = null; }
    if (suggested !== null && e?.price.value && suggested >= e.price.value) { flags.push(`Suggested stop ${suggested} is at or above the price ${e.price.value}: discarded`); suggested = null; }
    if (suggested !== null && isAnchored(suggested, anchors) === false) flags.push(`Suggested stop ${suggested} is not anchored to a level in the evidence`);
    r.flags.push(...flags);
    return { ...out, symbol: b.symbol, currentStop: current, suggestedStop: suggested, price: e?.price.value ?? null, atr: e?.atr14 ?? null, evidenceIds: checkIds(out.evidenceIds, r.evidence, 'stop review', flags), findings: verifyFindings(out.findings, r.evidence, 'stop review', flags), note: 'A stop is an order that may fill below its trigger; it limits but does not cap the loss. Changes are made by you in TWS: the terminal is read-only.' };
}

function filterDiscoveries(r: Runner, out: import('@/lib/research/task-schemas').DiscoveryOutput, screened: { symbol: string; eligible: boolean }[]) {
    const allowed = new Set(screened.filter((s) => s.eligible).map((s) => s.symbol));
    const kept: { symbol: string; reason: string; evidenceIds: string[]; priority: string }[] = [];
    for (const c of out.candidates) {
        const sym = c.symbol.toUpperCase();
        if (!allowed.has(sym)) { r.flags.push(`Dropped discovery "${sym}": not among the screened candidates`); continue; }
        kept.push({ symbol: sym, reason: c.reason, evidenceIds: checkIds(c.evidenceIds, r.evidence, `discovery ${sym}`, r.flags), priority: c.priority });
    }
    return kept;
}

// ---- Briefings ----

export const BRIEFING_LABELS: Record<BriefingKind, string> = {
    pre_market: 'Pre-market briefing', intraday: 'Intraday update', post_market: 'Post-market review', weekly: 'Weekly deep research', crypto_weekend: 'Crypto weekend update', manual: 'Briefing',
};

export async function runBriefing(userId: string, kind: BriefingKind, ctl: RunControl = nullControl, o: { now?: Date; settings?: AiSettingsView; force?: boolean } = {}): Promise<RunOutcome> {
    const startedAt = new Date();
    const settings = o.settings ?? (await getAiSettings(userId));
    await ctl.step('context', 'running');
    const ctx = await loadResearchContext(userId, settings, o.now ?? new Date());
    await ctl.step('context', 'done');
    const depth = kind === 'weekly' || kind === 'pre_market' ? 'comprehensive' : kind === 'intraday' ? 'quick' : settings.depth;
    const r = new Runner(ctx, ctl, !!o.force, depth);
    const pending: PendingRec[] = [];
    const cap = settings.preferences.maxInstrumentsPerRun;

    await ctl.step('monitors', 'running');
    const ran = await runDueMonitors(userId, 'with_briefings', ctx.now).catch(() => []);
    await ctl.step('monitors', 'done', ran.length ? `${ran.filter((x) => x.ok).length} of ${ran.length} monitor(s) ran` : 'No monitors enabled');
    await ctl.step('macro_data', 'running');
    const macro = await gatherMacro({ now: ctx.now, force: o.force });
    r.add(macro.items, macro.gaps);
    const news = await marketNews({ now: ctx.now, force: o.force });
    r.add(news.items, news.gaps);
    const monitorEv = await monitorFindingsEvidence(userId, ctx.now);
    r.add(monitorEv.items, monitorEv.gaps);
    await ctl.step('macro_data', 'done', macro.regime.description);

    const sections: Record<string, unknown> = { kind };
    const cryptoOnly = kind === 'crypto_weekend';
    if (!cryptoOnly) {
        sections.macro = depth === 'comprehensive' ? await macroTask(r, macro) : null;
        sections.portfolio = await portfolioTask(r, macro);
    }

    // Instruments: holdings needing attention first, then plans near entry, then ranked screen results
    const held = [...new Set(ctx.investment.positions.filter((p) => !cryptoOnly || p.assetType === 'crypto').map((p) => p.symbol))];
    const plans = ctx.investment.plans.filter((p) => ['ready', 'watching', 'idea'].includes(p.status) && (!cryptoOnly || /-USD$/.test(p.symbol))).sort((a, b) => Math.abs(a.distanceToEntry ?? 1) - Math.abs(b.distanceToEntry ?? 1)).map((p) => p.symbol);
    const ranked = ctx.investment.analysis.filter((a) => a.screens?.score !== null && a.screens?.score !== undefined && (!cryptoOnly || /-USD$/.test(a.symbol))).sort((a, b) => (b.screens!.score ?? 0) - (a.screens!.score ?? 0)).map((a) => a.symbol);
    const symbols = [...new Set([...held, ...plans, ...ranked])].slice(0, kind === 'intraday' ? Math.min(cap, 6) : cap);
    const assets: Record<string, Proposal | null> = {};
    for (const s of symbols) {
        await r.checkCancel();
        await ctl.step(`evidence:${s}`, 'running');
        const b = await gatherAsset(ctx, s, { force: o.force });
        await ctl.step(`evidence:${s}`, 'done');
        assets[s] = (await analyseAsset(r, b, macro, pending)).proposal;
    }
    sections.assets = assets;

    let discoveries: ReportDraft['discoveries'] = [];
    if (kind === 'weekly' || kind === 'pre_market') {
        await ctl.step('discovery', 'running');
        const c = await discoveryCandidates(ctx, { theme: null, force: o.force });
        r.add(c.items, c.gaps);
        const out = await r.run('discovery', null, DiscoverySchema, 'discovery', systemPrompt('discovery', principles(ctx)), userMessage({ today: today(ctx), header: regimeHeader(macro), evidence: c.items, gaps: c.gaps, question: QUESTIONS.discovery(null) }), () => demoDiscovery(c.screened.filter((x) => x.eligible).map((x) => ({ symbol: x.symbol, evidenceId: x.evidenceId!, score: x.score }))), false);
        if (out) discoveries = filterDiscoveries(r, out, c.screened);
        await ctl.step('discovery', out ? 'done' : 'failed');
    }

    // The strategist's briefing text: from the regime, news, monitors and the validated proposals
    await ctl.step('briefing', 'running');
    const proposalLines = Object.entries(assets).map(([s, p]) => p ? `- ${s}: ${p.action} (${p.status}) — ${p.thesis.slice(0, 200)}` : `- ${s}: no proposal (task failed)`).join('\n');
    const briefEv = [macro.regimeEvidence, ...macro.items.slice(1, 14), ...news.items, ...monitorEv.items, ctx.portfolioEvidence];
    const out = await r.run('strategist', null, BriefingSchema, 'briefing', systemPrompt('strategist', principles(ctx)), userMessage({ today: today(ctx), header: regimeHeader(macro), context: `VALIDATED DECISIONS (from the terminal's validator; do not change them):\n${proposalLines || '(none)'}`, evidence: briefEv, gaps: r.gaps, question: QUESTIONS.briefing(BRIEFING_LABELS[kind].toLowerCase()) }), () => demoBriefing(BRIEFING_LABELS[kind], briefEv));
    await ctl.step('briefing', out ? 'done' : 'failed');
    if (out) {
        const flags: string[] = [];
        sections.briefing = { ...out as BriefingOutput, overnight: verifyFindings(out.overnight, r.evidence, 'briefing (overnight)', flags), keyRisks: verifyFindings(out.keyRisks, r.evidence, 'briefing (risks)', flags) };
        r.flags.push(...flags);
    }
    sections.capital = { baseCurrency: ctx.investment.baseCurrency, uncommittedBase: ctx.investment.cash.uncommittedBase, committedToBuysBase: ctx.investment.cash.committedToBuysBase, totalBase: ctx.investment.cash.totalBase, /* stored locally only; sent to a model only when amounts are shared */ mandates: ctx.deployment.mandates.filter((m) => m.status === 'active').map((m) => ({ name: m.name, environment: m.environment, remainingBase: m.result.remainingBase, fundableNowBase: m.fundableNowBase, riskBudgetBase: m.result.riskBudgetBase, violations: m.result.violations })) };
    sections.earnings = ctx.investment.positions.filter((p) => p.earningsDate).map((p) => ({ symbol: p.symbol, date: p.earningsDate }));
    sections.monitorFindings = monitorEv.items.map((e) => e.id);
    return finish(r, { kind: 'briefing', mode: kind, title: `${BRIEFING_LABELS[kind]} · ${today(ctx)}`, request: { kind }, regime: macro, sections, discoveries }, pending, startedAt);
}

