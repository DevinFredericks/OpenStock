import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// One AI call attempt: what it cost, whether it worked. Used for spending limits and the usage history.
export interface IAiUsage extends Document {
    userId: string;
    at: Date;
    task: string;
    jobId: string | null;
    provider: string;
    modelId: string;
    external: boolean;
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: number | null; // null = no price configured for this model
    ok: boolean;
    errorKind: string | null;
    error: string | null;
    latencyMs: number;
}

const AiUsageSchema = new Schema<IAiUsage>(
    {
        userId: { type: String, required: true },
        at: { type: Date, required: true },
        task: { type: String, required: true },
        jobId: { type: String, default: null },
        provider: { type: String, required: true },
        modelId: { type: String, required: true },
        external: { type: Boolean, required: true },
        inputTokens: { type: Number, default: null },
        outputTokens: { type: Number, default: null },
        costUsd: { type: Number, default: null },
        ok: { type: Boolean, required: true },
        errorKind: { type: String, default: null },
        error: { type: String, default: null, maxlength: 500 },
        latencyMs: { type: Number, required: true },
    },
    { versionKey: false }
);
AiUsageSchema.index({ userId: 1, at: -1 });
AiUsageSchema.index({ at: 1 }, { expireAfterSeconds: 400 * 86_400 });

const compiled: Model<IAiUsage> = (models?.AiUsage as Model<IAiUsage>) || model<IAiUsage>('AiUsage', AiUsageSchema);
export const AiUsage: Model<IAiUsage> = compiled;
export function aiUsageModel(db: DbHandle): Model<IAiUsage> {
    return modelOn(db, 'AiUsage', AiUsageSchema, compiled);
}
