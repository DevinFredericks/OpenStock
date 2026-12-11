import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// One analysis run: the job record (status, progress, errors) and its results, kept as history.
export interface IScreenRun extends Document {
    userId: string;
    trigger: 'manual' | 'pre_market' | 'intraday' | 'post_market';
    slot: string | null; // scheduled slot id (date + kind), so a slot runs once
    status: 'running' | 'ok' | 'partial' | 'failed';
    startedAt: Date;
    finishedAt?: Date;
    progress: { done: number; total: number };
    counts: { instruments: number; evaluated: number; ranked: number; hits: number; failed: number };
    failures: string[];
    config: unknown; // screening config and settings used
    results: unknown[]; // ScreenRow[] (lib/analysis/run.server.ts)
    contextSnapshotId?: string;
    createdAt: Date;
    updatedAt: Date;
}

const ScreenRunSchema = new Schema<IScreenRun>(
    {
        userId: { type: String, required: true },
        trigger: { type: String, enum: ['manual', 'pre_market', 'intraday', 'post_market'], required: true },
        slot: { type: String, default: null },
        status: { type: String, enum: ['running', 'ok', 'partial', 'failed'], required: true },
        startedAt: { type: Date, required: true },
        finishedAt: Date,
        progress: { done: { type: Number, default: 0 }, total: { type: Number, default: 0 } },
        counts: { type: Schema.Types.Mixed, default: {} },
        failures: { type: [String], default: [] },
        config: { type: Schema.Types.Mixed },
        results: { type: Schema.Types.Mixed, default: [] },
        contextSnapshotId: String,
    },
    { timestamps: true, minimize: false }
);
ScreenRunSchema.index({ userId: 1, startedAt: -1 });
ScreenRunSchema.index({ userId: 1, slot: 1 }, { unique: true, partialFilterExpression: { slot: { $type: 'string' } } });
ScreenRunSchema.index({ startedAt: 1 }, { expireAfterSeconds: 400 * 86_400 }); // about 13 months of history

const compiled: Model<IScreenRun> = (models?.ScreenRun as Model<IScreenRun>) || model<IScreenRun>('ScreenRun', ScreenRunSchema);
export const ScreenRun: Model<IScreenRun> = compiled;
export function screenRunModel(db: DbHandle): Model<IScreenRun> {
    return modelOn(db, 'ScreenRun', ScreenRunSchema, compiled);
}
