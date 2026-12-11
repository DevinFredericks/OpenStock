import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import type { StrategyProfileData } from '@/lib/strategy/profiles';
import { TIMEFRAMES } from '@/lib/terminal/types';

// A user's strategy profile (validated by lib/strategy/profiles.ts before every write).
export interface IStrategyProfile extends Document, Omit<StrategyProfileData, never> {
    userId: string;
    createdAt: Date;
    updatedAt: Date;
}

const StrategyProfileSchema = new Schema<IStrategyProfile>(
    {
        userId: { type: String, required: true, index: true },
        templateKey: { type: String, default: null },
        name: { type: String, required: true, trim: true, maxlength: 80 },
        description: { type: String, default: '', maxlength: 1000 },
        timeframe: { type: String, enum: [...TIMEFRAMES], required: true },
        benchmark: { type: String, required: true, uppercase: true, maxlength: 15 },
        technical: { type: Schema.Types.Mixed, required: true },
        constraints: { type: Schema.Types.Mixed, required: true },
        risk: { type: Schema.Types.Mixed, required: true },
        fundamentalCriteria: { type: [String], default: [] },
        qualitativeCriteria: { type: [String], default: [] },
    },
    { timestamps: true, minimize: false }
);
StrategyProfileSchema.index({ userId: 1, name: 1 }, { unique: true });

const compiled: Model<IStrategyProfile> = (models?.StrategyProfile as Model<IStrategyProfile>) || model<IStrategyProfile>('StrategyProfile', StrategyProfileSchema);
export const StrategyProfile: Model<IStrategyProfile> = compiled;
export function strategyProfileModel(db: DbHandle): Model<IStrategyProfile> {
    return modelOn(db, 'StrategyProfile', StrategyProfileSchema, compiled);
}
