import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import { makeImmutable } from '@/database/immutable';
import type { Proposal } from '@/lib/research/proposal';
import type { Evidence } from '@/lib/research/evidence';

// One recommendation as it was made: never updated. Later views supersede it with a new record; user decisions
// are separate records (RecommendationDecision). Everything needed to judge it later is stored with it.
export interface IRecommendation extends Document {
    userId: string;
    reportId: string;
    jobId: string | null;
    symbol: string;
    instrumentId: string | null;
    environment: string; // paper | live | manual | none: the mandate's accounts, for paper/live separation
    proposal: Proposal;
    evidence: Evidence[]; // the cited items, copied
    marketData: Record<string, unknown>; // price and the technical evaluation used
    portfolioContext: Record<string, unknown>; // minimised: weights, exposure, cash headroom, mandate status
    strategyConfig: Record<string, unknown>; // profile and mandate settings at the time
    provider: string;
    aiModel: string;
    demo: boolean;
    promptVersion: string;
    schemaVersion: string;
    supersedes: string | null;
    contentHash: string;
    createdAt: Date;
}

const RecommendationSchema = new Schema<IRecommendation>(
    {
        userId: { type: String, required: true, index: true },
        reportId: { type: String, required: true },
        jobId: { type: String, default: null },
        symbol: { type: String, required: true },
        instrumentId: { type: String, default: null },
        environment: { type: String, required: true },
        proposal: { type: Schema.Types.Mixed, required: true },
        evidence: { type: Schema.Types.Mixed, default: () => [] },
        marketData: { type: Schema.Types.Mixed, default: {} },
        portfolioContext: { type: Schema.Types.Mixed, default: {} },
        strategyConfig: { type: Schema.Types.Mixed, default: {} },
        provider: { type: String, required: true },
        aiModel: { type: String, required: true },
        demo: { type: Boolean, required: true },
        promptVersion: { type: String, required: true },
        schemaVersion: { type: String, required: true },
        supersedes: { type: String, default: null },
        contentHash: { type: String, required: true },
        createdAt: { type: Date, required: true },
    },
    { versionKey: false, minimize: false }
);
RecommendationSchema.index({ userId: 1, symbol: 1, createdAt: -1 });
RecommendationSchema.index({ userId: 1, contentHash: 1 }, { unique: true });
makeImmutable(RecommendationSchema, 'Recommendation');

const compiled: Model<IRecommendation> = (models?.Recommendation as Model<IRecommendation>) || model<IRecommendation>('Recommendation', RecommendationSchema);
export const Recommendation: Model<IRecommendation> = compiled;
export function recommendationModel(db: DbHandle): Model<IRecommendation> {
    return modelOn(db, 'Recommendation', RecommendationSchema, compiled);
}
