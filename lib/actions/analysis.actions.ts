'use server';

// Analysis settings, strategy profiles and manual analysis runs. Nothing here touches the broker.

import { revalidatePath } from 'next/cache';
import { connectToDatabase } from '@/database/mongoose';
import { analysisSettingsModel } from '@/database/models/analysis-settings.model';
import { investmentPlanModel } from '@/database/models/investment-plan.model';
import { mandateModel } from '@/database/models/mandate.model';
import { profileAssignmentModel } from '@/database/models/profile-assignment.model';
import { screenRunModel } from '@/database/models/screen-run.model';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { watchlistListModel } from '@/database/models/watchlist-list.model';
import { requireUserId } from '@/lib/better-auth/auth';
import { InputError, number, objectId, oneOf, run, text, type ActionResult } from '@/lib/actions/validate';
import { SCREEN_IDS, type ScreenThresholds } from '@/lib/analysis/screens';
import { startAnalysisRun, type RunSummary } from '@/lib/analysis/run.server';
import { CALENDARS } from '@/lib/market-history/calendar';
import { PROFILE_TEMPLATES, validateProfile, type StrategyProfileData } from '@/lib/strategy/profiles';
import { TIMEFRAMES, type Timeframe } from '@/lib/terminal/types';
import type { TrendLabel } from '@/lib/analysis/evaluate';

const refresh = () => { for (const p of ['/opportunities', '/strategies', '/deployment', '/command-center']) revalidatePath(p); };

// ---- Runs ----

export type RunStartResult = { ok: true; id: string } | { ok: false; error: string; runningId?: string };

export async function runAnalysisNow(): Promise<RunStartResult> {
    let userId: string;
    try { userId = await requireUserId(); } catch { return { ok: false, error: 'Please sign in again' }; }
    try {
        const r = await startAnalysisRun(userId, 'manual');
        if (!r.started) return { ok: false, error: 'An analysis run is already in progress', runningId: r.runId ?? undefined };
        return { ok: true, id: r.runId };
    } catch (e) {
        console.error('Analysis run failed to start', e);
        return { ok: false, error: 'The analysis could not be started' };
    }
}

export async function getRunProgress(runId: string): Promise<RunSummary | null> {
    const userId = await requireUserId();
    if (typeof runId !== 'string' || !/^[a-f0-9]{24}$/.test(runId)) return null;
    const db = await connectToDatabase();
    const r = await screenRunModel(db).findOne({ _id: runId, userId }, { results: 0, config: 0 }).lean();
    if (!r) return null;
    return {
        id: String(r._id), trigger: r.trigger, status: r.status, startedAt: new Date(r.startedAt).toISOString(), finishedAt: r.finishedAt ? new Date(r.finishedAt).toISOString() : null,
        progress: r.progress ?? { done: 0, total: 0 }, counts: r.counts ?? {}, failures: r.failures ?? [],
    };
}

// ---- Settings ----

const THRESHOLD_LIMITS: Record<keyof ScreenThresholds, [number, number]> = {
    nearEntryPct: [0, 0.5], rsiOversold: [1, 60], drawdownPct: [0.01, 0.95], crossWindow: [1, 60], minBarsBelowBeforeRecovery: [1, 250],
    rsImprovementPts: [0.001, 1], breakoutRelVolume: [0.5, 10], minRewardRisk: [0.5, 20], nearStopPct: [0, 0.5], holdingDrawdownPct: [0.01, 0.95],
};

export type AnalysisSettingsInput = {
    historySource: string;
    benchmark: string;
    thresholds?: Partial<Record<keyof ScreenThresholds, number | string>>;
    weights?: Partial<Record<string, number | string>>;
    schedule: { enabled: boolean; calendar: string; preMarketMinutes?: number | string | null; intradayEveryMinutes?: number | string | null; postMarketMinutes?: number | string | null };
};

export async function saveAnalysisSettings(input: AnalysisSettingsInput): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const benchmark = String(input.benchmark ?? '').trim().toUpperCase();
        if (!/^[A-Z0-9^.=\-]{1,15}$/.test(benchmark)) throw new InputError('Benchmark must be a symbol such as SPY');
        const thresholds: Record<string, number> = {};
        for (const [k, [lo, hi]] of Object.entries(THRESHOLD_LIMITS)) {
            const v = number(input.thresholds?.[k as keyof ScreenThresholds], k, { min: lo });
            if (v === undefined) continue;
            if (v > hi) throw new InputError(`${k} must be at most ${hi}`);
            thresholds[k] = v;
        }
        const weights: Record<string, number> = {};
        for (const id of SCREEN_IDS) {
            const v = number(input.weights?.[id], `Weight ${id}`);
            if (v === undefined) continue;
            if (v > 10) throw new InputError('Weights must be between 0 and 10');
            weights[id] = v;
        }
        const calendar = oneOf(input.schedule?.calendar, Object.keys(CALENDARS).filter((c) => c !== 'CRYPTO'), 'Schedule calendar', 'US');
        const minutes = (v: unknown, field: string, lo: number, hi: number) => {
            const n = number(v, field);
            if (n === undefined || n === 0) return null;
            if (n < lo || n > hi) throw new InputError(`${field} must be between ${lo} and ${hi} minutes`);
            return Math.round(n);
        };
        const db = await connectToDatabase();
        await analysisSettingsModel(db).updateOne({ userId }, {
            $set: {
                historySource: oneOf(input.historySource, ['auto', 'yahoo', 'ibkr'] as const, 'History source', 'auto'),
                benchmark,
                screening: { thresholds, weights },
                schedule: {
                    enabled: input.schedule?.enabled === true,
                    calendar,
                    preMarketMinutes: minutes(input.schedule?.preMarketMinutes, 'Pre-market offset', 5, 600),
                    intradayEveryMinutes: minutes(input.schedule?.intradayEveryMinutes, 'Intraday interval', 15, 480),
                    postMarketMinutes: minutes(input.schedule?.postMarketMinutes, 'Post-market offset', 5, 600),
                },
            },
            $setOnInsert: { userId },
        }, { upsert: true, runValidators: true });
        refresh();
        return { ok: true };
    });
}

// ---- Strategy profiles ----

export async function createProfileFromTemplate(templateKey: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const t = PROFILE_TEMPLATES.find((p) => p.templateKey === templateKey);
        if (!t) throw new InputError('Unknown template');
        const db = await connectToDatabase();
        const Profiles = strategyProfileModel(db);
        let name = t.name;
        for (let i = 2; await Profiles.exists({ userId, name }); i++) name = `${t.name} (${i})`;
        const doc = await Profiles.create({ ...structuredClone(t), name, userId });
        refresh();
        return { ok: true, id: String(doc._id) };
    });
}

type Num = number | string;
// Percentages arrive as typed (5 = 5%) and are stored as fractions.
export type ProfileInput = Pick<StrategyProfileData, 'name' | 'description' | 'timeframe' | 'benchmark' | 'fundamentalCriteria' | 'qualitativeCriteria'> & {
    technical: { allowedTrends: string[]; maxAnnualVolatility: Num | null; thresholds?: Record<string, Num>; weights?: Record<string, Num> };
    constraints: { maxPositionPct: Num; maxSectorPct: Num; maxPortfolioRiskPct: Num };
    risk: { riskPerTradePct: Num; minRewardRisk: Num; requireStop: boolean };
};

export async function saveProfile(id: string, input: ProfileInput): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const Profiles = strategyProfileModel(db);
        const existing = await Profiles.findOne({ _id: objectId(id, 'Profile'), userId }).lean();
        if (!existing) throw new InputError('Profile not found');
        const pct = (v: unknown, field: string) => { const n = number(v, field, { required: true })!; return n / 100; };
        const optPct = (v: unknown, field: string) => { const n = number(v, field); return n === undefined ? null : n / 100; };
        const thresholds: Record<string, number> = {};
        for (const k of Object.keys(THRESHOLD_LIMITS)) { const v = number(input.technical.thresholds?.[k], k); if (v !== undefined) thresholds[k] = v; }
        const weights: Record<string, number> = {};
        for (const k of SCREEN_IDS) { const v = number(input.technical.weights?.[k], k); if (v !== undefined) weights[k] = v; }
        const candidate: StrategyProfileData = {
            templateKey: existing.templateKey ?? null,
            name: text(input.name, 'Name', 80, true)!,
            description: text(input.description, 'Description', 1000) ?? '',
            timeframe: oneOf<Timeframe>(input.timeframe, TIMEFRAMES, 'Timeframe'),
            benchmark: String(input.benchmark ?? ''),
            technical: { allowedTrends: (input.technical.allowedTrends ?? []) as TrendLabel[], maxAnnualVolatility: optPct(input.technical.maxAnnualVolatility, 'Maximum volatility'), thresholds, weights },
            constraints: { maxPositionPct: pct(input.constraints.maxPositionPct, 'Maximum position'), maxSectorPct: pct(input.constraints.maxSectorPct, 'Maximum sector'), maxPortfolioRiskPct: pct(input.constraints.maxPortfolioRiskPct, 'Maximum portfolio risk') },
            risk: { riskPerTradePct: pct(input.risk.riskPerTradePct, 'Risk per trade'), minRewardRisk: number(input.risk.minRewardRisk, 'Minimum reward-to-risk', { required: true })!, requireStop: input.risk.requireStop === true },
            fundamentalCriteria: Array.isArray(input.fundamentalCriteria) ? input.fundamentalCriteria.map(String) : [],
            qualitativeCriteria: Array.isArray(input.qualitativeCriteria) ? input.qualitativeCriteria.map(String) : [],
        };
        const v = validateProfile(candidate);
        if (!v.ok) throw new InputError(v.error);
        await Profiles.updateOne({ _id: existing._id, userId }, { $set: v.profile }, { runValidators: true });
        refresh();
        return { ok: true, id };
    });
}

// Deleting a profile detaches it from plans, watchlists and mandates; nothing else is deleted.
export async function deleteProfile(id: string): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const res = await strategyProfileModel(db).deleteOne({ _id: objectId(id, 'Profile'), userId });
        if (res.deletedCount === 0) throw new InputError('Profile not found');
        await Promise.all([
            investmentPlanModel(db).updateMany({ userId, strategyProfileId: id }, { $unset: { strategyProfileId: 1 } }),
            profileAssignmentModel(db).deleteMany({ userId, profileId: id }),
            mandateModel(db).updateMany({ userId, strategyProfileId: id }, { $set: { strategyProfileId: null } }),
        ]);
        refresh();
        return { ok: true };
    });
}

// Watchlist: 'starred' (the main watchlist) or a named list id. profileId null removes the assignment.
export async function assignProfileToWatchlist(targetId: string, profileId: string | null): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        if (targetId !== 'starred' && !(await watchlistListModel(db).exists({ _id: objectId(targetId, 'Watchlist'), userId }))) throw new InputError('Watchlist not found');
        const Assign = profileAssignmentModel(db);
        if (!profileId) await Assign.deleteOne({ userId, targetType: 'watchlist', targetId });
        else {
            if (!(await strategyProfileModel(db).exists({ _id: objectId(profileId, 'Profile'), userId }))) throw new InputError('Profile not found');
            await Assign.updateOne({ userId, targetType: 'watchlist', targetId }, { $set: { profileId }, $setOnInsert: { userId, targetType: 'watchlist', targetId } }, { upsert: true });
        }
        refresh();
        return { ok: true };
    });
}

export async function assignProfileToPlan(planId: string, profileId: string | null): Promise<ActionResult> {
    return run(async () => {
        const userId = await requireUserId();
        const db = await connectToDatabase();
        const _id = objectId(planId, 'Plan');
        if (profileId && !(await strategyProfileModel(db).exists({ _id: objectId(profileId, 'Profile'), userId }))) throw new InputError('Profile not found');
        const res = await investmentPlanModel(db).updateOne({ _id, userId }, profileId ? { $set: { strategyProfileId: profileId } } : { $unset: { strategyProfileId: 1 } });
        if (res.matchedCount === 0) throw new InputError('Plan not found');
        refresh();
        return { ok: true };
    });
}
