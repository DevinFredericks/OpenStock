import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Per-user analysis preferences: history source, benchmark, screening overrides and the schedule.
export interface IAnalysisSettings extends Document {
    userId: string;
    historySource: 'auto' | 'yahoo' | 'ibkr';
    benchmark: string;
    screening: { thresholds?: Record<string, number>; weights?: Record<string, number> };
    schedule: {
        enabled: boolean;
        calendar: string; // exchange calendar id (US by default)
        preMarketMinutes: number | null; // minutes before the open; null = off
        intradayEveryMinutes: number | null; // null = off
        postMarketMinutes: number | null; // minutes after the close; null = off
    };
    createdAt: Date;
    updatedAt: Date;
}

const AnalysisSettingsSchema = new Schema<IAnalysisSettings>(
    {
        userId: { type: String, required: true, unique: true },
        historySource: { type: String, enum: ['auto', 'yahoo', 'ibkr'], default: 'auto' },
        benchmark: { type: String, default: 'SPY', uppercase: true, trim: true, maxlength: 15 },
        screening: { type: Schema.Types.Mixed, default: {} },
        schedule: {
            enabled: { type: Boolean, default: false },
            calendar: { type: String, default: 'US' },
            preMarketMinutes: { type: Number, default: 60, min: 5, max: 600 },
            intradayEveryMinutes: { type: Number, default: null, min: 15, max: 480 },
            postMarketMinutes: { type: Number, default: 30, min: 5, max: 600 },
        },
    },
    { timestamps: true, minimize: false }
);

const compiled: Model<IAnalysisSettings> = (models?.AnalysisSettings as Model<IAnalysisSettings>) || model<IAnalysisSettings>('AnalysisSettings', AnalysisSettingsSchema);
export const AnalysisSettings: Model<IAnalysisSettings> = compiled;
export function analysisSettingsModel(db: DbHandle): Model<IAnalysisSettings> {
    return modelOn(db, 'AnalysisSettings', AnalysisSettingsSchema, compiled);
}
