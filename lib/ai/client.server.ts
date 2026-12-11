// The one way the terminal calls a model. Per task it resolves provider and model from the user's AI settings,
// then: refuses external providers in local-only mode, refuses payloads containing private values, enforces the
// spending and request limits, calls with a timeout and retries, validates the JSON against the task schema (one
// repair attempt), and records every attempt's usage and cost.

import { connectToDatabase } from '@/database/mongoose';
import { aiSettingsModel, type IAiSettings, type TaskAssignment } from '@/database/models/ai-settings.model';
import { aiUsageModel } from '@/database/models/ai-usage.model';
import { checkBudget, costUsd, priceFor, type Spend } from '@/lib/ai/budget';
import { findForbidden } from '@/lib/ai/privacy';
import { redact } from '@/lib/redact';
import { callProvider, isConfigured, isExternal, PROVIDER_IDS, providerEnv, ProviderError, type ProviderId, type ProviderResponse } from '@/lib/ai/providers';
import { formatIssues, parseJsonText, type Schema } from '@/lib/ai/schema';
import { DEFAULT_PRINCIPLES, type TaskId } from '@/lib/ai/tasks';

export type AiSettingsView = {
    privacy: IAiSettings['privacy'];
    defaultTask: TaskAssignment;
    tasks: Partial<Record<TaskId, TaskAssignment>>;
    prices: IAiSettings['prices'];
    limits: IAiSettings['limits'];
    depth: IAiSettings['depth'];
    principles: string[];
    preferences: IAiSettings['preferences'];
    schedule: IAiSettings['schedule'];
    notifications: IAiSettings['notifications'];
    data: IAiSettings['data'];
};

export const DEFAULT_AI_SCHEDULE: IAiSettings['schedule'] = { enabled: false, calendar: 'US', preMarketMinutes: 75, intradayEveryMinutes: null, postMarketMinutes: 45, weekly: null, cryptoWeekend: null };

export async function getAiSettings(userId: string): Promise<AiSettingsView> {
    const db = await connectToDatabase();
    const s = await aiSettingsModel(db).findOne({ userId }).lean();
    return {
        privacy: s?.privacy ?? { mode: 'local_only', shareAmounts: false },
        defaultTask: s?.defaultTask ?? { provider: '', model: '' },
        tasks: (s?.tasks ?? {}) as AiSettingsView['tasks'],
        prices: s?.prices ?? [],
        limits: { dailyUsd: 2, monthlyUsd: 30, dailyRequests: 200, maxOutputTokens: 4000, ...(s?.limits ?? {}) },
        depth: s?.depth ?? 'quick',
        principles: s?.principles?.length ? s.principles : DEFAULT_PRINCIPLES,
        preferences: { interests: '', defaultTimeframe: 'position', maxInstrumentsPerRun: 12, ...(s?.preferences ?? {}) },
        schedule: { ...DEFAULT_AI_SCHEDULE, ...(s?.schedule ?? {}) },
        notifications: s?.notifications ?? { email: false, desktop: false },
        data: s?.data ?? { webSearch: 'none' },
    };
}

export function assignmentFor(s: Pick<AiSettingsView, 'tasks' | 'defaultTask'>, task: TaskId): { provider: ProviderId; model: string } | null {
    const a = s.tasks[task]?.provider ? s.tasks[task]! : s.defaultTask;
    if (!a?.provider || !(PROVIDER_IDS as readonly string[]).includes(a.provider)) return null;
    return { provider: a.provider as ProviderId, model: a.provider === 'demo' ? 'demo-deterministic' : a.model };
}

export class AiPolicyError extends Error {
    constructor(public kind: 'not_configured' | 'local_only' | 'privacy' | 'budget' | 'invalid_output', message: string) {
        super(message);
        this.name = 'AiPolicyError';
    }
}

export async function spendSoFar(userId: string, now = new Date()): Promise<Spend> {
    const db = await connectToDatabase();
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const rows = await aiUsageModel(db).aggregate<{ _id: string; usd: number; n: number; unpriced: number }>([
        { $match: { userId, at: { $gte: monthStart } } },
        { $group: { _id: { $cond: [{ $gte: ['$at', dayStart] }, 'today', 'earlier'] }, usd: { $sum: { $ifNull: ['$costUsd', 0] } }, n: { $sum: 1 }, unpriced: { $sum: { $cond: [{ $and: ['$external', { $eq: ['$costUsd', null] }] }, 1, 0] } } } },
    ]);
    const today = rows.find((r) => r._id === 'today');
    const earlier = rows.find((r) => r._id === 'earlier');
    return { todayUsd: today?.usd ?? 0, monthUsd: (today?.usd ?? 0) + (earlier?.usd ?? 0), requestsToday: today?.n ?? 0, unpricedExternalToday: today?.unpriced ?? 0 };
}

export type CallMeta = {
    provider: ProviderId;
    model: string; // as reported by the provider
    external: boolean;
    inputTokens: number;
    outputTokens: number;
    costUsd: number | null;
    attempts: number;
    repaired: boolean;
    latencyMs: number;
    demo: boolean;
};

export type StructuredCall<T> = {
    userId: string;
    task: TaskId;
    jobId?: string | null;
    system: string;
    user: string;
    schema: Schema<T>;
    schemaName: string;
    forbidden: string[]; // private values that must not appear in the payload
    demo: () => T; // deterministic output for the demo provider (also used in tests)
    temperature?: number | null;
    maxAttempts?: number;
    timeoutMs?: number;
    settings?: AiSettingsView;
    deps?: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; record?: boolean; spend?: Spend; env?: Record<string, string | undefined> };
};

const sleepReal = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function callStructured<T>(c: StructuredCall<T>): Promise<{ value: T; meta: CallMeta }> {
    const settings = c.settings ?? (await getAiSettings(c.userId));
    const assigned = assignmentFor(settings, c.task);
    if (!assigned) throw new AiPolicyError('not_configured', `No AI provider is set for ${c.task} (AI settings)`);
    const { provider, model } = assigned;
    const env = providerEnv(provider, c.deps?.env);
    const external = isExternal(provider, env);
    const started = Date.now();
    const record = c.deps?.record !== false;
    const db = record ? await connectToDatabase() : null;
    const log = async (o: { ok: boolean; model: string; inputTokens: number | null; outputTokens: number | null; costUsd: number | null; errorKind?: string; error?: string; latencyMs: number }) => {
        if (!db) return;
        await aiUsageModel(db).create({ userId: c.userId, at: new Date(), task: c.task, jobId: c.jobId ?? null, provider, modelId: o.model, external, inputTokens: o.inputTokens, outputTokens: o.outputTokens, costUsd: o.costUsd, ok: o.ok, errorKind: o.errorKind ?? null, error: o.error ? redact(o.error).slice(0, 500) : null, latencyMs: o.latencyMs });
    };

    if (provider === 'demo') {
        const v = c.schema.parse(c.demo());
        if (!v.ok) throw new AiPolicyError('invalid_output', `Demo output does not match the schema: ${formatIssues(v.issues)}`);
        await log({ ok: true, model: 'demo-deterministic', inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 0 });
        return { value: v.value, meta: { provider, model: 'demo-deterministic', external: false, inputTokens: 0, outputTokens: 0, costUsd: 0, attempts: 1, repaired: false, latencyMs: 0, demo: true } };
    }

    const conf = isConfigured(provider, env);
    if (!conf.ok) throw new AiPolicyError('not_configured', conf.reason);
    if (!model) throw new AiPolicyError('not_configured', `No model chosen for ${c.task} (AI settings → connection test lists the provider's models)`);
    if (external && settings.privacy.mode === 'local_only') throw new AiPolicyError('local_only', `Local-only mode is on: ${provider} would send data off this computer. Use a local model or allow external providers in AI settings.`);
    const leaks = findForbidden(`${c.system}\n${c.user}`, c.forbidden);
    if (leaks.length) throw new AiPolicyError('privacy', `Not sent: the request contained ${[...new Set(leaks)].join(', ')}`);

    const price = priceFor(settings.prices, provider, model);
    const spend = c.deps?.spend ?? (record ? await spendSoFar(c.userId) : { todayUsd: 0, monthUsd: 0, requestsToday: 0, unpricedExternalToday: 0 });
    const budget = checkBudget({ limits: settings.limits, spend, external, price, promptChars: c.system.length + c.user.length });
    if (!budget.ok) throw new AiPolicyError('budget', budget.reason);

    const maxAttempts = c.maxAttempts ?? 3;
    const sleep = c.deps?.sleep ?? sleepReal;
    let user = c.user;
    let repaired = false;
    let tokensIn = 0;
    let tokensOut = 0;
    let cost: number | null = 0;
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const t0 = Date.now();
        let res: ProviderResponse;
        try {
            res = await callProvider(provider, env, {
                model, system: c.system, user, schema: c.schema.json(), schemaName: c.schemaName,
                maxOutputTokens: settings.limits.maxOutputTokens, temperature: c.temperature === undefined ? 0.2 : c.temperature, timeoutMs: c.timeoutMs ?? 120_000,
            }, c.deps?.fetchImpl);
        } catch (e) {
            const pe = e instanceof ProviderError ? e : new ProviderError('unavailable', (e as Error).message);
            await log({ ok: false, model, inputTokens: null, outputTokens: null, costUsd: null, errorKind: pe.kind, error: pe.message, latencyMs: Date.now() - t0 });
            lastError = pe;
            if (!pe.retryable || attempt === maxAttempts) throw pe;
            await sleep(pe.retryAfterMs ?? Math.min(30_000, 1000 * 2 ** (attempt - 1)));
            continue;
        }
        const thisCost = costUsd(price, res.inputTokens, res.outputTokens);
        tokensIn += res.inputTokens ?? 0;
        tokensOut += res.outputTokens ?? 0;
        cost = cost === null || thisCost === null ? (external ? null : 0) : cost + thisCost;
        const parsed = parseJsonText(res.text);
        const valid = parsed.ok ? c.schema.parse(parsed.value) : null;
        if (valid?.ok) {
            await log({ ok: true, model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, costUsd: thisCost, latencyMs: Date.now() - t0 });
            return { value: valid.value, meta: { provider, model: res.model, external, inputTokens: tokensIn, outputTokens: tokensOut, costUsd: cost, attempts: attempt, repaired, latencyMs: Date.now() - started, demo: false } };
        }
        const problem = !parsed.ok ? parsed.error : formatIssues(valid!.ok ? [] : valid!.issues);
        await log({ ok: false, model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, costUsd: thisCost, errorKind: 'invalid_output', error: problem, latencyMs: Date.now() - t0 });
        lastError = new AiPolicyError('invalid_output', `The model's answer did not match the required structure: ${problem}`);
        if (repaired || attempt === maxAttempts) throw lastError;
        // One repair attempt: same task, told exactly what was wrong
        repaired = true;
        user = `${c.user}\n\nYour previous answer was rejected by the validator: ${problem}\nReturn a corrected JSON object only.`;
    }
    throw lastError ?? new AiPolicyError('invalid_output', 'No valid answer');
}
