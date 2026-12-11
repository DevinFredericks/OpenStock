// Research and briefing jobs: persisted progress, logs, cancellation, retries, one job at a time per user (lease),
// a global concurrency cap, unique scheduled slots, and recovery of jobs interrupted by a restart. A report is
// written once, at the end, under the job's id (unique), so an interrupted job can never produce a duplicate, and a
// job that did not finish every required step is stored as incomplete, never as complete.

import mongoose from 'mongoose';
import { connectToDatabase } from '@/database/mongoose';
import { researchJobModel, type IResearchJob, type JobStep } from '@/database/models/research-job.model';
import { acquireLock, releaseLock } from '@/lib/analysis/run.server';
import { runBriefing, runResearch, CancelledError, BRIEFING_LABELS, type BriefingKind, type ResearchRequest, type RunControl } from '@/lib/research/engine.server';
import { notifyUser } from '@/lib/research/notify.server';
import { redact } from '@/lib/redact';

export const MAX_CONCURRENT_JOBS = 2;
const STALE_MS = 5 * 60_000;

export type JobSpec = { kind: 'research'; request: ResearchRequest } | { kind: 'briefing'; briefing: BriefingKind };
export type StartJobResult = { started: true; jobId: string } | { started: false; reason: 'busy' | 'slot_done' | 'capacity'; jobId: string | null };

const lockName = (userId: string) => `research:${userId}`;

export async function recoverInterrupted(now = new Date()): Promise<number> {
    const db = await connectToDatabase();
    const r = await researchJobModel(db).updateMany(
        { status: { $in: ['running', 'queued'] }, heartbeatAt: { $lt: new Date(now.getTime() - STALE_MS) } },
        { $set: { status: 'interrupted', finishedAt: now, error: 'The server stopped or the job stalled before it finished. No report was published; retry to run it again.' } },
    );
    return r.modifiedCount;
}

export async function startJob(userId: string, spec: JobSpec, o: { trigger?: IResearchJob['trigger']; slot?: string | null; retryOf?: string | null; wait?: boolean; now?: Date } = {}): Promise<StartJobResult> {
    const db = await connectToDatabase();
    const jobs = researchJobModel(db);
    const now = o.now ?? new Date();
    await recoverInterrupted(now);
    if (o.slot) {
        const done = await jobs.findOne({ userId, slot: o.slot }, { _id: 1 }).lean();
        if (done) return { started: false, reason: 'slot_done', jobId: String(done._id) };
    }
    const running = await jobs.countDocuments({ status: 'running', heartbeatAt: { $gte: new Date(now.getTime() - STALE_MS) } });
    if (running >= MAX_CONCURRENT_JOBS) return { started: false, reason: 'capacity', jobId: null };
    const id = new mongoose.Types.ObjectId();
    if (!(await acquireLock(lockName(userId), String(id), now))) {
        const cur = await jobs.findOne({ userId, status: 'running' }).sort({ startedAt: -1 }).lean();
        return { started: false, reason: 'busy', jobId: cur ? String(cur._id) : null };
    }
    try {
        await jobs.create({
            _id: id, userId, kind: spec.kind, mode: spec.kind === 'research' ? spec.request.mode : spec.briefing, trigger: o.trigger ?? 'manual', slot: o.slot ?? null,
            request: spec.kind === 'research' ? { ...spec.request } : { briefing: spec.briefing }, status: 'running', steps: [], progress: { done: 0, total: 0 },
            log: [{ at: now, level: 'info', message: 'Started' }], cancelRequested: false, retryOf: o.retryOf ?? null, reportId: null, error: null, heartbeatAt: now, startedAt: now, finishedAt: null,
        });
    } catch (e) {
        await releaseLock(lockName(userId), String(id));
        if ((e as { code?: number }).code === 11000) {
            const done = await jobs.findOne({ userId, slot: o.slot }, { _id: 1 }).lean();
            return { started: false, reason: 'slot_done', jobId: done ? String(done._id) : null };
        }
        throw e;
    }
    const work = execute(userId, String(id), spec);
    if (o.wait) await work;
    else work.catch((e) => console.error('[research] job failed', String(id), (e as Error).message));
    return { started: true, jobId: String(id) };
}

function control(userId: string, jobId: string): RunControl {
    let lastCancelCheck = 0;
    let cancelled = false;
    return {
        jobId,
        async step(id, status, detail = null) {
            const db = await connectToDatabase();
            const jobs = researchJobModel(db);
            const job = await jobs.findById(jobId, { steps: 1 }).lean();
            const steps: JobStep[] = job?.steps ?? [];
            const i = steps.findIndex((s) => s.id === id);
            const label = id.replace(':', ' · ').replace(/_/g, ' ');
            if (i < 0) steps.push({ id, label, status: status === 'running' ? 'running' : status, detail, required: !id.startsWith('bear') && !/^(fundamental|technical|catalyst|discovery):?/.test(id) });
            else steps[i] = { ...steps[i], status: status === 'running' ? 'running' : status, detail: detail ?? steps[i].detail };
            const done = steps.filter((s) => s.status === 'done' || s.status === 'failed' || s.status === 'skipped').length;
            await jobs.updateOne({ _id: jobId }, { $set: { steps, progress: { done, total: steps.length }, heartbeatAt: new Date() } });
            await acquireLock(lockName(userId), jobId); // renew the lease while making progress
        },
        async log(level, message) {
            const db = await connectToDatabase();
            await researchJobModel(db).updateOne({ _id: jobId }, { $push: { log: { $each: [{ at: new Date(), level, message: redact(message).slice(0, 1000) }], $slice: -200 } }, $set: { heartbeatAt: new Date() } });
        },
        async cancelled() {
            if (cancelled) return true;
            if (Date.now() - lastCancelCheck < 1500) return false;
            lastCancelCheck = Date.now();
            const db = await connectToDatabase();
            const j = await researchJobModel(db).findById(jobId, { cancelRequested: 1 }).lean();
            cancelled = !!j?.cancelRequested;
            return cancelled;
        },
    };
}

async function execute(userId: string, jobId: string, spec: JobSpec): Promise<void> {
    const db = await connectToDatabase();
    const jobs = researchJobModel(db);
    const ctl = control(userId, jobId);
    try {
        const out = spec.kind === 'research' ? await runResearch(userId, spec.request, ctl) : await runBriefing(userId, spec.briefing, ctl);
        await jobs.updateOne({ _id: jobId }, { $set: { status: out.status, reportId: out.reportId, finishedAt: new Date(), heartbeatAt: new Date() } });
        await ctl.log(out.status === 'complete' ? 'info' : 'warn', out.status === 'complete' ? 'Finished' : 'Finished with failed steps: published as INCOMPLETE');
        if (spec.kind === 'briefing') {
            await notifyUser(userId, { title: `${BRIEFING_LABELS[spec.briefing]}${out.status === 'complete' ? ' ready' : ' incomplete'}`, body: out.title, url: `/briefings/${out.reportId}` }).catch(() => undefined);
        }
    } catch (e) {
        const cancelled = e instanceof CancelledError;
        await jobs.updateOne({ _id: jobId }, { $set: { status: cancelled ? 'cancelled' : 'failed', error: cancelled ? null : redact((e as Error).message).slice(0, 1000), finishedAt: new Date(), heartbeatAt: new Date() } });
        await ctl.log(cancelled ? 'warn' : 'error', cancelled ? 'Cancelled: no report was published' : `Failed: ${(e as Error).message}`);
    } finally {
        await releaseLock(lockName(userId), jobId);
    }
}

export async function cancelJob(userId: string, jobId: string): Promise<boolean> {
    const db = await connectToDatabase();
    const r = await researchJobModel(db).updateOne({ _id: jobId, userId, status: 'running' }, { $set: { cancelRequested: true } });
    return r.modifiedCount === 1;
}

export async function retryJob(userId: string, jobId: string): Promise<StartJobResult> {
    const db = await connectToDatabase();
    const j = await researchJobModel(db).findOne({ _id: jobId, userId }).lean();
    if (!j) return { started: false, reason: 'busy', jobId: null };
    const spec: JobSpec = j.kind === 'briefing' ? { kind: 'briefing', briefing: (j.request as { briefing: BriefingKind }).briefing } : { kind: 'research', request: j.request as ResearchRequest };
    return startJob(userId, spec, { trigger: 'retry', retryOf: jobId });
}

export type JobView = { id: string; kind: string; mode: string; trigger: string; status: string; steps: JobStep[]; progress: { done: number; total: number }; log: { at: string; level: string; message: string }[]; reportId: string | null; error: string | null; retryOf: string | null; startedAt: string; finishedAt: string | null; cancelRequested: boolean };

const view = (j: IResearchJob): JobView => ({
    id: String(j._id), kind: j.kind, mode: j.mode, trigger: j.trigger, status: j.status, steps: j.steps, progress: j.progress,
    log: j.log.map((l) => ({ at: new Date(l.at).toISOString(), level: l.level, message: l.message })), reportId: j.reportId, error: j.error, retryOf: j.retryOf,
    startedAt: j.startedAt.toISOString(), finishedAt: j.finishedAt?.toISOString() ?? null, cancelRequested: j.cancelRequested,
});

export async function listJobs(userId: string, limit = 20): Promise<JobView[]> {
    const db = await connectToDatabase();
    await recoverInterrupted();
    return (await researchJobModel(db).find({ userId }).sort({ startedAt: -1 }).limit(limit).lean<IResearchJob[]>()).map(view);
}

export async function getJob(userId: string, jobId: string): Promise<JobView | null> {
    const db = await connectToDatabase();
    const j = await researchJobModel(db).findOne({ _id: jobId, userId }).lean<IResearchJob>();
    return j ? view(j) : null;
}
