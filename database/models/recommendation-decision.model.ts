import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import { makeImmutable } from '@/database/immutable';

// The user's response to a recommendation. Append-only: a changed mind is a new decision; the latest one counts.
export interface IRecommendationDecision extends Document {
    userId: string;
    recommendationId: string;
    decision: 'accept' | 'reject' | 'modify' | 'defer';
    reason: string;
    modifications: { entryLow: number | null; entryHigh: number | null; stop: number | null; target: number | null; quantity: number | null } | null;
    linkedExecutionIds: string[]; // fills the user links to this decision (read-only broker data)
    createdAt: Date;
}

const RecommendationDecisionSchema = new Schema<IRecommendationDecision>(
    {
        userId: { type: String, required: true },
        recommendationId: { type: String, required: true },
        decision: { type: String, enum: ['accept', 'reject', 'modify', 'defer'], required: true },
        reason: { type: String, default: '', maxlength: 2000 },
        modifications: { type: Schema.Types.Mixed, default: null },
        linkedExecutionIds: { type: [String], default: [] },
        createdAt: { type: Date, required: true },
    },
    { versionKey: false }
);
RecommendationDecisionSchema.index({ userId: 1, recommendationId: 1, createdAt: -1 });
makeImmutable(RecommendationDecisionSchema, 'RecommendationDecision');

const compiled: Model<IRecommendationDecision> = (models?.RecommendationDecision as Model<IRecommendationDecision>) || model<IRecommendationDecision>('RecommendationDecision', RecommendationDecisionSchema);
export const RecommendationDecision: Model<IRecommendationDecision> = compiled;
export function recommendationDecisionModel(db: DbHandle): Model<IRecommendationDecision> {
    return modelOn(db, 'RecommendationDecision', RecommendationDecisionSchema, compiled);
}
