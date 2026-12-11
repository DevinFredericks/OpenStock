import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Shared cache of public research data (filings, fundamentals, macro series, news). Holds no user data, so it is
// shared across users. Kept 30 days after retrieval for stale fallbacks.
export interface IResearchCache extends Document {
    key: string;
    data: unknown;
    retrievedAt: Date;
    expiresAt: Date;
    purgeAt: Date;
}

const ResearchCacheSchema = new Schema<IResearchCache>(
    {
        key: { type: String, required: true, unique: true },
        data: { type: Schema.Types.Mixed, required: true },
        retrievedAt: { type: Date, required: true },
        expiresAt: { type: Date, required: true },
        purgeAt: { type: Date, required: true },
    },
    { versionKey: false, minimize: false }
);
ResearchCacheSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

const compiled: Model<IResearchCache> = (models?.ResearchCache as Model<IResearchCache>) || model<IResearchCache>('ResearchCache', ResearchCacheSchema);
export const ResearchCache: Model<IResearchCache> = compiled;
export function researchCacheModel(db: DbHandle): Model<IResearchCache> {
    return modelOn(db, 'ResearchCache', ResearchCacheSchema, compiled);
}
