'use server';

// AI research, briefings, monitors, decisions, journal and AI settings. Server actions are public endpoints: every
// input is re-validated here and every query is scoped to the session's user. Nothing here can place, modify or
// cancel a broker order.

import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { requireUserId } from '@/lib/better-auth/auth';
import { aiSettingsModel } from '@/database/models/ai-settings.model';
import { recommendationModel } from '@/database/models/recommendation.model';
import { recommendationDecisionModel } from '@/database/models/recommendation-decision.model';
import { researchReportModel } from '@/database/models/research-report.model';
import { monitorModel } from '@/database/models/monitor.model';
import { journalEntryModel, JOURNAL_KINDS } from '@/database/models/journal-entry.model';
import { appNotificationModel } from '@/database/models/app-notification.model';
import { watchlistModel } from '@/database/models/watchlist.model';
import { executionModel } from '@/database/models/execution.model';
import { InputError, number, objectId, oneOf, run, text, type ActionResult } from '@/lib/actions/validate';
import { PROVIDER_IDS, isConfigured, isExternal, listModels, providerEnv, type ProviderId } from '@/lib/ai/providers';
import { callStructured, getAiSettings } from '@/lib/ai/client.server';
import { object, string } from '@/lib/ai/schema';
import { TASK_IDS } from '@/lib/ai/tasks';
import { CALENDARS } from '@/lib/market-history/calendar';
import { startJob, cancelJob, retryJob, getJob, type JobView } from '@/lib/research/jobs.server';
import { BRIEFING_KINDS, RESEARCH_MODES, type BriefingKind, type ResearchRequest } from '@/lib/research/engine.server';
import { MONITOR_TEMPLATES, type MonitorThreshold } from '@/lib/research/monitor-templates';
import { runMonitor } from '@/lib/research/monitors.server';

const SYMBOL = /^[A-Z0-9][A-Z0-9.\-^=]{0,19}$/;
const MODEL = /^[A-Za-z0-9._:\/@-]{1,120}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const refresh = () => { for (const p of ['/research', '/briefings', '/journal', '/settings', '/command-center']) revalidatePath(p); };
const sym = (v: unknown, field = 'Symbol') => { const s = String(v ?? '').trim().toUpperCase(); if (!SYMBOL.test(s)) throw new InputError(`${field} is not valid`); return s; };
const nullableNum = (v: unknown, field: string, min = 0, max = Number.MAX_SAFE_INTEGER) => {
    if (v === null || v === undefined || v === '') return null;
    const n = number(v, field, { min })!;
    if (n > max) throw new InputError(`${field} must be ${max} or less`);
    return n;
};
const validTz = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

// ---- AI settings ----

export type AiSettingsInput = {
    privacyMode: string;
    shareAmounts: boolean;
    defaultProvider: string;
    defaultModel: string;
    tasks: Partial<Record<string, { provider: string; model: string }>>;
    prices: { provider: string; model: string; inputPerMTokUsd: number | string; outputPerMTokUsd: number | string }[];
    dailyUsd: number | string | null;
    monthlyUsd: number | string | null;
    dailyRequests: number | string | null;
    maxOutputTokens: number | string;
    depth: string;
    principles: string[];
    interests: string;
    defaultTimeframe: string;
    maxInstrumentsPerRun: number | string;
    schedule: { enabled: boolean; calendar: string; preMarketMinutes: number | string | null; intradayEveryMinutes: number | string | null; postMarketMinutes: number | string | null; weeklyDay: number | string | null; weeklyTime: string; cryptoTimes: string; cryptoTz: string };
    emailNotifications: boolean;
    desktopNotifications: boolean;
    webSearch: string;
};

const assignment = (p: unknown, m: unknown, field: string) => {
    const provider = String(p ?? '');
    if (provider === '') return { provider: '', model: '' };
    oneOf(provider, PROVIDER_IDS, `${field} provider`);
    const model = provider === 'demo' ? '' : String(m ?? '').trim();
    if (provider !== 'demo' && !MODEL.test(model)) throw new InputError(`${field}: choose a model (use "Test connection" to list the provider's models)`);
    return { provider, model };
};

export async function saveAiSettings(input: AiSettingsInput): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const tasks: Record<string, { provider: string; model: string }> = {};
        for (const t of TASK_IDS) {
            const a = input.tasks?.[t];
            if (a?.provider) tasks[t] = assignment(a.provider, a.model, `Task "${t}"`);
        }
        const prices = (input.prices ?? []).slice(0, 40).filter((p) => p.provider && p.model).map((p) => ({
            provider: oneOf(p.provider, PROVIDER_IDS, 'Price provider'), model: (() => { const m = String(p.model).trim(); if (!MODEL.test(m)) throw new InputError('Price: model id is not valid'); return m; })(),
            inputPerMTokUsd: number(p.inputPerMTokUsd, 'Input price', { required: true })!, outputPerMTokUsd: number(p.outputPerMTokUsd, 'Output price', { required: true })!,
        }));
        const principles = (input.principles ?? []).map((x) => String(x).trim()).filter(Boolean).slice(0, 6);
        if (principles.some((p) => p.length > 500)) throw new InputError('Each principle must be 500 characters or fewer');
        const s = input.schedule;
        const calendar = String(s?.calendar ?? 'US');
        if (!CALENDARS[calendar] || CALENDARS[calendar].alwaysOpen) throw new InputError('Calendar is not valid');
        const weeklyDay = s?.weeklyDay === null || s?.weeklyDay === '' || s?.weeklyDay === undefined ? null : number(s.weeklyDay, 'Weekly day', { min: 0 })!;
        if (weeklyDay !== null && (weeklyDay > 6 || !HHMM.test(s.weeklyTime))) throw new InputError('Weekly research needs a weekday and a time (HH:MM)');
        const cryptoTimes = String(s?.cryptoTimes ?? '').split(/[,\s]+/).filter(Boolean);
        if (cryptoTimes.some((t) => !HHMM.test(t))) throw new InputError('Crypto weekend times must be HH:MM, separated by commas');
        const cryptoTz = String(s?.cryptoTz || 'UTC');
        if (!validTz(cryptoTz)) throw new InputError('Crypto weekend time zone is not valid');
        const intraday = nullableNum(s?.intradayEveryMinutes, 'Intraday interval', 15, 390);
        const doc = {
            privacy: { mode: oneOf(input.privacyMode, ['local_only', 'external_allowed'] as const, 'Privacy mode'), shareAmounts: !!input.shareAmounts },
            defaultTask: assignment(input.defaultProvider, input.defaultModel, 'Default'),
            tasks, prices,
            limits: { dailyUsd: nullableNum(input.dailyUsd, 'Daily limit', 0, 10_000), monthlyUsd: nullableNum(input.monthlyUsd, 'Monthly limit', 0, 100_000), dailyRequests: nullableNum(input.dailyRequests, 'Daily requests', 1, 100_000), maxOutputTokens: number(input.maxOutputTokens, 'Max output tokens', { required: true, min: 256 })! },
            depth: oneOf(input.depth, ['quick', 'comprehensive'] as const, 'Depth'),
            principles,
            preferences: { interests: text(input.interests, 'Interests', 1000) ?? '', defaultTimeframe: oneOf(input.defaultTimeframe, ['swing', 'position', 'long_term'] as const, 'Timeframe', 'position'), maxInstrumentsPerRun: Math.min(40, number(input.maxInstrumentsPerRun, 'Instruments per run', { required: true, min: 1 })!) },
            schedule: {
                enabled: !!s?.enabled, calendar, preMarketMinutes: nullableNum(s?.preMarketMinutes, 'Pre-market minutes', 5, 600), intradayEveryMinutes: intraday, postMarketMinutes: nullableNum(s?.postMarketMinutes, 'Post-market minutes', 5, 600),
                weekly: weeklyDay !== null ? { weekday: weeklyDay, time: s.weeklyTime } : null, cryptoWeekend: cryptoTimes.length ? { times: cryptoTimes.slice(0, 4), tz: cryptoTz } : null,
            },
            notifications: { email: !!input.emailNotifications, desktop: !!input.desktopNotifications },
            data: { webSearch: oneOf(input.webSearch, ['none', 'brave', 'tavily'] as const, 'Web search', 'none') },
        };
        if (doc.limits.maxOutputTokens > 32_000) throw new InputError('Max output tokens must be 32000 or less');
        const db = await connectToDatabase();
        await aiSettingsModel(db).updateOne({ userId }, { $set: doc }, { upsert: true });
        refresh();
        return { ok: true };
    });
}

export type ConnectionTest = { ok: true; provider: string; external: boolean; models: string[]; note: string | null } | { ok: false; error: string };

// Lists the provider's current models. Costs nothing: no tokens are used.
export async function testAiConnection(provider: string): Promise<ConnectionTest> {
    try {
        await requireUserId();
        const id = oneOf(provider, PROVIDER_IDS, 'Provider') as ProviderId;
        if (id === 'demo') return { ok: true, provider: id, external: false, models: ['demo-deterministic'], note: 'Built-in demo: deterministic placeholder output, no AI.' };
        const env = providerEnv(id);
        const c = isConfigured(id, env);
        if (!c.ok) return { ok: false, error: c.reason };
        const models = await listModels(id, env, fetch, 15_000);
        return { ok: true, provider: id, external: isExternal(id, env), models: models.slice(0, 200), note: models.length ? null : 'Connected, but the provider listed no models.' };
    } catch (e) {
        return { ok: false, error: (e as Error).message.slice(0, 300) };
    }
}

// A tiny structured request through the full client (privacy, limits, validation, usage). Uses a few tokens.
export async function testAiCall(provider: string, model: string): Promise<{ ok: true; detail: string } | { ok: false; error: string }> {
    try {
        const userId = await requireUserId();
        const a = assignment(provider, model, 'Test');
        const settings = await getAiSettings(userId);
        const r = await callStructured({
            userId, task: 'custom', system: 'Reply with the JSON object requested. This is a connection test.', user: 'Return {"reply":"ok"}.',
            schema: object({ reply: string({ max: 20 }) }), schemaName: 'connection_test', forbidden: [], demo: () => ({ reply: 'ok' }),
            settings: { ...settings, defaultTask: a, tasks: {}, limits: { ...settings.limits, maxOutputTokens: 300 } }, maxAttempts: 1, timeoutMs: 30_000,
        });
        return { ok: true, detail: `${r.meta.model}: "${r.value.reply}" · ${r.meta.inputTokens} in / ${r.meta.outputTokens} out tokens${r.meta.costUsd !== null ? ` · $${r.meta.costUsd.toFixed(5)}` : ' · no price set'}${r.meta.external ? ' · external' : ' · local'}` };
    } catch (e) {
        return { ok: false, error: (e as Error).message.slice(0, 300) };
    }
}

// ---- Jobs ----

export type StartResult = { ok: true; id: string } | { ok: false; error: string; jobId?: string | null };

export async function startResearch(input: ResearchRequest): Promise<StartResult> {
    try {
        const userId = await requireUserId();
        const mode = oneOf(input.mode, RESEARCH_MODES, 'Mode');
        const req: ResearchRequest = { mode, depth: input.depth ? oneOf(input.depth, ['quick', 'comprehensive'] as const, 'Depth') : undefined, force: !!input.force };
        if (['asset', 'stop_review', 'task'].includes(mode)) req.symbol = sym(input.symbol);
        if (mode === 'task') { req.task = oneOf(input.task, ['fundamental', 'technical', 'catalyst', 'macro'] as const, 'Task'); if (req.task === 'macro') delete req.symbol; }
        if (mode === 'compare') { req.symbols = [...new Set((input.symbols ?? []).map((s) => sym(s)))].slice(0, 6); if (req.symbols.length < 2) throw new InputError('Compare needs at least two symbols'); }
        if (mode === 'custom') { req.question = text(input.question, 'Question', 2000, true); req.symbols = (input.symbols ?? []).filter(Boolean).map((s) => sym(s)).slice(0, 4); }
        if (mode === 'watchlist') req.listId = input.listId && input.listId !== 'starred' ? String(objectId(input.listId, 'List')) : 'starred';
        if (mode === 'thesis') req.planId = String(objectId(input.planId, 'Plan'));
        if (mode === 'discover') req.theme = text(input.theme, 'Theme', 80);
        const r = await startJob(userId, { kind: 'research', request: req });
        if (r.started) return { ok: true, id: r.jobId };
        return { ok: false, error: r.reason === 'busy' ? 'A research job is already running' : r.reason === 'capacity' ? 'The server is running its maximum number of research jobs; try again shortly' : 'Already done', jobId: r.jobId };
    } catch (e) {
        return { ok: false, error: e instanceof InputError ? e.message : 'Could not start the research' };
    }
}

export async function startBriefing(kind: string): Promise<StartResult> {
    try {
        const userId = await requireUserId();
        const k = oneOf(kind, BRIEFING_KINDS, 'Briefing') as BriefingKind;
        const r = await startJob(userId, { kind: 'briefing', briefing: k });
        if (r.started) return { ok: true, id: r.jobId };
        return { ok: false, error: r.reason === 'busy' ? 'A research job is already running' : 'The server is busy; try again shortly', jobId: r.jobId };
    } catch (e) {
        return { ok: false, error: e instanceof InputError ? e.message : 'Could not start the briefing' };
    }
}

export async function getResearchJob(id: string): Promise<JobView | null> {
    const userId = await requireUserId();
    if (!/^[a-f0-9]{24}$/.test(id)) return null;
    return getJob(userId, id);
}

export async function cancelResearch(id: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const ok = await cancelJob(userId, String(objectId(id, 'Job')));
        return ok ? { ok: true } : { ok: false, error: 'The job is not running' };
    });
}

export async function retryResearch(id: string): Promise<StartResult> {
    const userId = await requireUserId();
    const r = await retryJob(userId, String(objectId(id, 'Job')));
    return r.started ? { ok: true, id: r.jobId } : { ok: false, error: r.reason === 'busy' ? 'A research job is already running' : 'Could not retry', jobId: r.jobId };
}

// ---- Decisions and discoveries ----

export async function recordDecision(input: { recommendationId: string; decision: string; reason: string; entryLow?: string | number | null; entryHigh?: string | number | null; stop?: string | number | null; target?: string | number | null; quantity?: string | number | null; executionIds?: string[]; journal?: boolean }): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const recId = String(objectId(input.recommendationId, 'Recommendation'));
        const rec = await recommendationModel(db).findOne({ _id: recId, userId }, { symbol: 1, 'proposal.action': 1 }).lean();
        if (!rec) throw new InputError('Recommendation not found');
        const decision = oneOf(input.decision, ['accept', 'reject', 'modify', 'defer'] as const, 'Decision');
        const reason = text(input.reason, 'Reason', 2000) ?? '';
        const modifications = decision === 'modify' ? { entryLow: nullableNum(input.entryLow, 'Entry low'), entryHigh: nullableNum(input.entryHigh, 'Entry high'), stop: nullableNum(input.stop, 'Stop'), target: nullableNum(input.target, 'Target'), quantity: nullableNum(input.quantity, 'Quantity') } : null;
        const execIds = (input.executionIds ?? []).map((x) => String(x).slice(0, 80)).filter(Boolean).slice(0, 20);
        if (execIds.length) {
            const found = await executionModel(db).countDocuments({ userId, execId: { $in: execIds } });
            if (found !== execIds.length) throw new InputError('One or more fills were not found in your account');
        }
        const d = await recommendationDecisionModel(db).create({ userId, recommendationId: recId, decision, reason, modifications, linkedExecutionIds: execIds, createdAt: new Date() });
        if (input.journal !== false) {
            await journalEntryModel(db).create({ userId, kind: 'decision', title: `${decision[0].toUpperCase()}${decision.slice(1)}: ${rec.symbol} (${rec.proposal.action.replace(/_/g, ' ')})`, body: reason, symbol: rec.symbol, recommendationId: recId, decision, executionIds: execIds, tags: [] });
        }
        refresh();
        return { ok: true, id: String(d._id) };
    });
}

export async function approveDiscovery(reportId: string, symbol: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const s = sym(symbol);
        const rep = await researchReportModel(db).findOne({ _id: String(objectId(reportId, 'Report')), userId }, { discoveries: 1 }).lean();
        const found = rep?.discoveries.find((d) => d.symbol === s);
        if (!found) throw new InputError('That symbol is not a discovery in this report');
        const exists = await watchlistModel(db).exists({ userId, symbol: s });
        if (!exists) await watchlistModel(db).create({ userId, symbol: s, company: s });
        await journalEntryModel(db).create({ userId, kind: 'note', title: `Added ${s} to the watchlist from discovery`, body: found.reason, symbol: s, tags: ['discovery'] });
        refresh();
        revalidatePath('/watchlist');
        return { ok: true };
    });
}

// ---- Monitors ----

export async function createMonitor(templateKey: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const tpl = MONITOR_TEMPLATES.find((t) => t.templateKey === templateKey);
        if (!tpl) throw new InputError('Unknown template');
        const db = await connectToDatabase();
        if ((await monitorModel(db).countDocuments({ userId })) >= 30) throw new InputError('Up to 30 monitors');
        const m = await monitorModel(db).create({ ...tpl, userId, enabled: false });
        refresh();
        return { ok: true, id: String(m._id) };
    });
}

export type MonitorInput = { name: string; description: string; symbols: string; macroSeries: string; keywords: string; prompt: string; schedule: string; news: boolean; filings: boolean; web: boolean; alertEmail: boolean; alertDesktop: boolean; thresholds: MonitorThreshold[] };

export async function updateMonitor(id: string, input: MonitorInput): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const list = (v: string, max: number, re: RegExp, field: string) => { const xs = String(v ?? '').split(/[,\n]+/).map((x) => x.trim()).filter(Boolean).slice(0, max); for (const x of xs) if (!re.test(x)) throw new InputError(`${field}: "${x}" is not valid`); return xs; };
        const thresholds = (input.thresholds ?? []).slice(0, 12).map((t, i) => ({
            id: String(t.id || `t${i}`).slice(0, 40), label: text(t.label, 'Threshold label', 120, true)!, source: oneOf(t.source, ['market', 'fred', 'symbol'] as const, 'Threshold source'),
            series: (() => { const s = String(t.series ?? '').trim(); if (!/^[A-Za-z0-9.\-^=]{1,30}$/.test(s)) throw new InputError('Threshold series is not valid'); return s; })(),
            metric: oneOf(t.metric, ['level', 'change1m', 'change3m', 'drawdown'] as const, 'Threshold metric'), op: oneOf(t.op, ['>', '<'] as const, 'Threshold comparison'),
            value: (() => { const n = Number(t.value); if (!Number.isFinite(n)) throw new InputError('Threshold value must be a number'); return n; })(),
        }));
        const r = await monitorModel(db).updateOne({ _id: String(objectId(id, 'Monitor')), userId }, { $set: {
            name: text(input.name, 'Name', 80, true), description: text(input.description, 'Description', 500) ?? '',
            symbols: list(input.symbols, 25, /^[A-Za-z0-9.\-^=]{1,20}$/, 'Symbols').map((s) => s.toUpperCase()), macroSeries: list(input.macroSeries, 15, /^[A-Za-z0-9]{2,20}$/, 'Macro series').map((s) => s.toUpperCase()),
            keywords: list(input.keywords, 15, /^.{2,60}$/, 'Keywords'), prompt: text(input.prompt, 'Prompt', 2000) ?? '', schedule: oneOf(input.schedule, ['with_briefings', 'daily', 'weekly', 'manual'] as const, 'Schedule'),
            sources: { news: !!input.news, filings: !!input.filings, web: !!input.web }, alerts: { email: !!input.alertEmail, desktop: !!input.alertDesktop }, thresholds,
        } });
        if (!r.matchedCount) throw new InputError('Monitor not found');
        refresh();
        return { ok: true };
    });
}

export async function setMonitorEnabled(id: string, enabled: boolean): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        await monitorModel(db).updateOne({ _id: String(objectId(id, 'Monitor')), userId }, { $set: { enabled: !!enabled } });
        refresh();
        return { ok: true };
    });
}

export async function deleteMonitor(id: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        await monitorModel(db).deleteOne({ _id: String(objectId(id, 'Monitor')), userId });
        refresh();
        return { ok: true };
    });
}

export async function runMonitorNow(id: string): Promise<ActionResult & { hits?: number }> {
    try {
        const userId = await requireUserId();
        const r = await runMonitor(userId, String(objectId(id, 'Monitor')), {});
        refresh();
        return { ok: true, id: r.findingId, hits: r.hits };
    } catch (e) {
        return { ok: false, error: e instanceof InputError ? e.message : `Monitor run failed: ${(e as Error).message.slice(0, 200)}` };
    }
}

// ---- Journal ----

export async function saveJournalEntry(input: { id?: string; kind: string; title: string; body: string; symbol?: string; tags?: string }): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const doc = {
            kind: oneOf(input.kind, JOURNAL_KINDS, 'Kind'), title: text(input.title, 'Title', 200, true)!, body: text(input.body, 'Text', 20_000) ?? '',
            symbol: input.symbol ? sym(input.symbol) : null, tags: String(input.tags ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 10).map((t) => t.slice(0, 30)),
        };
        const J = journalEntryModel(db);
        if (input.id) {
            const cur = await J.findOne({ _id: String(objectId(input.id, 'Entry')), userId });
            if (!cur) throw new InputError('Entry not found');
            if (cur.title !== doc.title || cur.body !== doc.body) cur.revisions.push({ at: new Date(), title: cur.title, body: cur.body });
            Object.assign(cur, doc);
            await cur.save();
            refresh();
            return { ok: true, id: String(cur._id) };
        }
        const e = await J.create({ ...doc, userId });
        refresh();
        return { ok: true, id: String(e._id) };
    });
}

export async function deleteJournalEntry(id: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        await journalEntryModel(db).deleteOne({ _id: String(objectId(id, 'Entry')), userId });
        refresh();
        return { ok: true };
    });
}

// ---- Notifications (polled by the browser) ----

export async function pendingNotifications(): Promise<{ id: string; title: string; body: string; url: string | null; desktop: boolean }[]> {
    const userId = await requireUserId();
    const db = await connectToDatabase();
    const ns = await appNotificationModel(db).find({ userId, deliveredAt: null }).sort({ createdAt: 1 }).limit(10).lean();
    if (ns.length) await appNotificationModel(db).updateMany({ _id: { $in: ns.map((n) => n._id) } }, { $set: { deliveredAt: new Date() } });
    return ns.map((n) => ({ id: String(n._id), title: n.title, body: n.body, url: n.url, desktop: n.desktop }));
}

