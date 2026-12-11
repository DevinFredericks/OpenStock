// In-process scheduler for analysis runs. Started once from instrumentation.ts when the Next.js server boots (dev
// or `next start`), independent of any open browser tab. Every minute it checks each user with a schedule enabled
// and starts the due slot's run. Overlap is prevented by the per-user lease (JobLock) and the unique slot id.
// It does nothing while the process is not running (computer asleep, server stopped): see ROADMAP "Scheduling".

import { connectToDatabase } from '@/database/mongoose';
import { analysisSettingsModel } from '@/database/models/analysis-settings.model';
import { CALENDARS } from '@/lib/market-history/calendar';
import { dueSlot } from '@/lib/analysis/schedule';
import { startAnalysisRun } from '@/lib/analysis/run.server';
import { aiSettingsModel } from '@/database/models/ai-settings.model';
import { monitorModel } from '@/database/models/monitor.model';
import { dueBriefing, type BriefingSchedule } from '@/lib/research/schedule';
import { startJob, recoverInterrupted } from '@/lib/research/jobs.server';
import { runMonitor } from '@/lib/research/monitors.server';

const TICK_MS = 60_000;
type G = typeof globalThis & { __mwtScheduler?: { timer: ReturnType<typeof setInterval>; lastTickAt: string | null; lastError: string | null } };

export function schedulerState() {
    const s = (globalThis as G).__mwtScheduler;
    return s ? { running: true, lastTickAt: s.lastTickAt, lastError: s.lastError } : { running: false, lastTickAt: null, lastError: null };
}

export async function tick(now = new Date()): Promise<{ started: string[] }> {
    const db = await connectToDatabase();
    const users = await analysisSettingsModel(db).find({ 'schedule.enabled': true }).lean();
    const started: string[] = [];
    for (const u of users) {
        const cal = CALENDARS[u.schedule.calendar] ?? CALENDARS.US;
        const slot = dueSlot(cal, u.schedule, now);
        if (!slot) continue;
        const r = await startAnalysisRun(u.userId, slot.kind, { slot: slot.id, now });
        if (r.started) started.push(`${u.userId}:${slot.id}`);
    }
    // AI briefings (Phase 4): off unless the user enabled a schedule in AI settings
    await recoverInterrupted(now);
    const ai = await aiSettingsModel(db).find({ 'schedule.enabled': true }).lean();
    for (const a of ai) {
        const slot = dueBriefing(a.schedule as BriefingSchedule, now);
        if (!slot) continue;
        const r = await startJob(a.userId, { kind: 'briefing', briefing: slot.kind }, { trigger: 'scheduled', slot: slot.id, now });
        if (r.started) started.push(`${a.userId}:${slot.id}`);
    }
    // Monitors on their own schedule (daily after 06:00 UTC; weekly on Mondays); "with briefings" ones run inside briefings
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 6));
    if (now >= dayStart) {
        const due = await monitorModel(db).find({ enabled: true, $or: [
            { schedule: 'daily', $or: [{ lastRunAt: null }, { lastRunAt: { $lt: dayStart } }] },
            ...(now.getUTCDay() === 1 ? [{ schedule: 'weekly', $or: [{ lastRunAt: null }, { lastRunAt: { $lt: dayStart } }] }] : []),
        ] }).lean();
        for (const m of due) {
            await runMonitor(m.userId, String(m._id), { now }).then(() => started.push(`${m.userId}:monitor:${m._id}`)).catch((e) => console.error('[scheduler] monitor', String(m._id), (e as Error).message));
        }
    }
    return { started };
}

export function startScheduler(): void {
    const g = globalThis as G;
    if (g.__mwtScheduler) return; // once per process (hot reload re-imports modules)
    const state: NonNullable<G['__mwtScheduler']> = { timer: setInterval(run, TICK_MS), lastTickAt: null, lastError: null };
    g.__mwtScheduler = state;
    state.timer.unref?.();
    async function run() {
        try {
            await tick();
            state.lastTickAt = new Date().toISOString();
            state.lastError = null;
        } catch (e) {
            state.lastError = (e as Error).message;
            console.error('[scheduler]', state.lastError);
        }
    }
    setTimeout(run, 5_000).unref?.();
    console.log('[scheduler] analysis and research scheduler started (checks every minute)');
}
