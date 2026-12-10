import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Exchange rates as reported by a source on a date. Not user data, but kept per user because IBKR's rates
// come from the user's own statements. Unique per user, source, date and pair.
export interface IFxRate extends Document {
    userId: string;
    source: 'ibkr-flex' | 'ibkr-account';
    date: string; // YYYY-MM-DD
    from: string;
    to: string;
    rate: number;
}

const FxRateSchema = new Schema<IFxRate>(
    {
        userId: { type: String, required: true },
        source: { type: String, required: true },
        date: { type: String, required: true },
        from: { type: String, required: true },
        to: { type: String, required: true },
        rate: { type: Number, required: true },
    },
    { timestamps: false, versionKey: false }
);

FxRateSchema.index({ userId: 1, source: 1, date: 1, from: 1, to: 1 }, { unique: true });

const compiled: Model<IFxRate> = (models?.FxRate as Model<IFxRate>) || model<IFxRate>('FxRate', FxRateSchema);
export const FxRate = compiled;
export function fxRateModel(db: DbHandle): Model<IFxRate> {
    return modelOn(db, 'FxRate', FxRateSchema, compiled);
}
