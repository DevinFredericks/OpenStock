import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Per-user terminal preferences. Kept out of the Better Auth user document so auth upgrades never touch it.
export interface ITerminalSettings extends Document {
    userId: string;
    baseCurrency: string;
    watchlistColumns: string[];
    nearStopPercent: number;
    nearEntryPercent: number;
    createdAt: Date;
    updatedAt: Date;
}

const TerminalSettingsSchema = new Schema<ITerminalSettings>(
    {
        userId: { type: String, required: true, unique: true },
        baseCurrency: { type: String, required: true, default: 'USD', uppercase: true, match: /^[A-Z]{3}$/ },
        watchlistColumns: { type: [String], default: undefined },
        nearStopPercent: { type: Number, default: 3, min: 0, max: 50 },
        nearEntryPercent: { type: Number, default: 5, min: 0, max: 50 },
    },
    { timestamps: true }
);

const compiled: Model<ITerminalSettings> =
    (models?.TerminalSettings as Model<ITerminalSettings>) || model<ITerminalSettings>('TerminalSettings', TerminalSettingsSchema);

export const TerminalSettings: Model<ITerminalSettings> = compiled;

export function terminalSettingsModel(db: DbHandle): Model<ITerminalSettings> {
    return modelOn(db, 'TerminalSettings', TerminalSettingsSchema, compiled);
}
