import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Per-user AI configuration. Holds no credentials: API keys live in .env on the server only.
export type TaskAssignment = { provider: string; model: string };
export type ModelPrice = { provider: string; model: string; inputPerMTokUsd: number; outputPerMTokUsd: number };

export interface IAiSettings extends Document {
    userId: string;
    privacy: { mode: 'local_only' | 'external_allowed'; shareAmounts: boolean };
    defaultTask: TaskAssignment;
    tasks: Record<string, TaskAssignment>; // per TaskId; missing = defaultTask
    prices: ModelPrice[];
    limits: { dailyUsd: number | null; monthlyUsd: number | null; dailyRequests: number | null; maxOutputTokens: number };
    depth: 'quick' | 'comprehensive';
    principles: string[];
    preferences: { interests: string; defaultTimeframe: string; maxInstrumentsPerRun: number };
    schedule: {
        enabled: boolean;
        calendar: string;
        preMarketMinutes: number | null; // comprehensive briefing, minutes before the open
        intradayEveryMinutes: number | null; // incremental (monitors and changed items)
        postMarketMinutes: number | null; // review, minutes after the close
        weekly: { weekday: number; time: string } | null; // deep research, exchange local time
        cryptoWeekend: { times: string[]; tz: string } | null; // Saturday and Sunday, independent of exchanges
    };
    notifications: { email: boolean; desktop: boolean };
    data: { webSearch: 'none' | 'brave' | 'tavily' };
    createdAt: Date;
    updatedAt: Date;
}

const AiSettingsSchema = new Schema<IAiSettings>(
    {
        userId: { type: String, required: true, unique: true },
        privacy: { mode: { type: String, enum: ['local_only', 'external_allowed'], default: 'local_only' }, shareAmounts: { type: Boolean, default: false } },
        defaultTask: { provider: { type: String, default: '' }, model: { type: String, default: '' } },
        tasks: { type: Schema.Types.Mixed, default: {} },
        prices: { type: [{ _id: false, provider: String, model: String, inputPerMTokUsd: Number, outputPerMTokUsd: Number }], default: [] },
        limits: {
            dailyUsd: { type: Number, default: 2 },
            monthlyUsd: { type: Number, default: 30 },
            dailyRequests: { type: Number, default: 200 },
            maxOutputTokens: { type: Number, default: 4000 },
        },
        depth: { type: String, enum: ['quick', 'comprehensive'], default: 'quick' },
        principles: { type: [String], default: undefined },
        preferences: { interests: { type: String, default: '' }, defaultTimeframe: { type: String, default: 'position' }, maxInstrumentsPerRun: { type: Number, default: 12 } },
        schedule: { type: Schema.Types.Mixed, default: () => ({ enabled: false, calendar: 'US', preMarketMinutes: 75, intradayEveryMinutes: null, postMarketMinutes: 45, weekly: null, cryptoWeekend: null }) },
        notifications: { email: { type: Boolean, default: false }, desktop: { type: Boolean, default: false } },
        data: { webSearch: { type: String, enum: ['none', 'brave', 'tavily'], default: 'none' } },
    },
    { timestamps: true, minimize: false }
);

const compiled: Model<IAiSettings> = (models?.AiSettings as Model<IAiSettings>) || model<IAiSettings>('AiSettings', AiSettingsSchema);
export const AiSettings: Model<IAiSettings> = compiled;
export function aiSettingsModel(db: DbHandle): Model<IAiSettings> {
    return modelOn(db, 'AiSettings', AiSettingsSchema, compiled);
}
