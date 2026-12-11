import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// A research or briefing job: progress, cancellation, logs, retry lineage. One job per (user, slot) for scheduled
// runs, so a restart never produces a second report for the same slot.
export type JobStep = { id: string; label: string; status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'; detail: string | null; required: boolean };

export interface IResearchJob extends Document {
    userId: string;
    kind: 'research' | 'briefing';
    mode: string;
    trigger: 'manual' | 'scheduled' | 'retry';
    slot: string | null;
    request: Record<string, unknown>;
    status: 'queued' | 'running' | 'complete' | 'incomplete' | 'failed' | 'cancelled' | 'interrupted';
    steps: JobStep[];
    progress: { done: number; total: number };
    log: { at: Date; level: 'info' | 'warn' | 'error'; message: string }[];
    cancelRequested: boolean;
    retryOf: string | null;
    reportId: string | null;
    error: string | null;
    heartbeatAt: Date;
    startedAt: Date;
    finishedAt: Date | null;
}

const ResearchJobSchema = new Schema<IResearchJob>(
    {
        userId: { type: String, required: true },
        kind: { type: String, enum: ['research', 'briefing'], required: true },
        mode: { type: String, required: true },
        trigger: { type: String, enum: ['manual', 'scheduled', 'retry'], required: true },
        slot: { type: String, default: null },
        request: { type: Schema.Types.Mixed, default: {} },
        status: { type: String, enum: ['queued', 'running', 'complete', 'incomplete', 'failed', 'cancelled', 'interrupted'], required: true },
        steps: { type: Schema.Types.Mixed, default: () => [] },
        progress: { done: { type: Number, default: 0 }, total: { type: Number, default: 0 } },
        log: { type: [{ _id: false, at: Date, level: String, message: { type: String, maxlength: 1000 } }], default: [] },
        cancelRequested: { type: Boolean, default: false },
        retryOf: { type: String, default: null },
        reportId: { type: String, default: null },
        error: { type: String, default: null },
        heartbeatAt: { type: Date, required: true },
        startedAt: { type: Date, required: true },
        finishedAt: { type: Date, default: null },
    },
    { versionKey: false, minimize: false }
);
ResearchJobSchema.index({ userId: 1, startedAt: -1 });
ResearchJobSchema.index({ userId: 1, slot: 1 }, { unique: true, partialFilterExpression: { slot: { $type: 'string' } } });
ResearchJobSchema.index({ startedAt: 1 }, { expireAfterSeconds: 400 * 86_400 });

const compiled: Model<IResearchJob> = (models?.ResearchJob as Model<IResearchJob>) || model<IResearchJob>('ResearchJob', ResearchJobSchema);
export const ResearchJob: Model<IResearchJob> = compiled;
export function researchJobModel(db: DbHandle): Model<IResearchJob> {
    return modelOn(db, 'ResearchJob', ResearchJobSchema, compiled);
}
