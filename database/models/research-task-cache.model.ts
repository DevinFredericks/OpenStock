import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// AI task outputs keyed by a hash of everything that went into them (task, prompt version, provider, model and the
// exact input). Identical inputs within the time-to-live reuse the answer instead of calling the provider again.
export interface IResearchTaskCache extends Document {
    userId: string;
    key: string;
    task: string;
    output: unknown;
    provider: string;
    aiModel: string;
    createdAt: Date;
    expiresAt: Date;
}

const ResearchTaskCacheSchema = new Schema<IResearchTaskCache>(
    {
        userId: { type: String, required: true },
        key: { type: String, required: true },
        task: { type: String, required: true },
        output: { type: Schema.Types.Mixed, required: true },
        provider: { type: String, required: true },
        aiModel: { type: String, required: true },
        createdAt: { type: Date, required: true },
        expiresAt: { type: Date, required: true },
    },
    { versionKey: false }
);
ResearchTaskCacheSchema.index({ userId: 1, key: 1 }, { unique: true });
ResearchTaskCacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const compiled: Model<IResearchTaskCache> = (models?.ResearchTaskCache as Model<IResearchTaskCache>) || model<IResearchTaskCache>('ResearchTaskCache', ResearchTaskCacheSchema);
export const ResearchTaskCache: Model<IResearchTaskCache> = compiled;
export function researchTaskCacheModel(db: DbHandle): Model<IResearchTaskCache> {
    return modelOn(db, 'ResearchTaskCache', ResearchTaskCacheSchema, compiled);
}
