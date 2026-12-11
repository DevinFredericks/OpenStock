import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import type { Bar, DividendEvent, HistoryProviderId, SplitEvent } from '@/lib/market-history/types';

// Cached daily history for one provider symbol. Market data, not personal data: shared by every user, keyed by
// provider + provider symbol (so two providers' series for the same company are never merged).
export interface IPriceSeries extends Document {
    key: string; // `${provider}:${providerSymbol}`
    provider: HistoryProviderId;
    providerSymbol: string;
    currency?: string;
    exchangeName?: string;
    exchangeTz?: string;
    instrumentType?: string;
    adjustment: 'split';
    bars: Bar[];
    splits: SplitEvent[];
    dividends: DividendEvent[];
    firstDate?: string;
    lastDate?: string;
    lastPrice?: number;
    lastPriceAt?: Date;
    demo?: boolean;
    fetchedAt?: Date; // last successful fetch
    fullFetchedAt?: Date; // last full (two-year) fetch
    lastAttemptAt?: Date;
    lastError?: string; // last failure, cleared on success
    lastUpdate?: { kind: 'full' | 'recent'; added: number; revised: number; reason?: string };
    createdAt: Date;
    updatedAt: Date;
}

const PriceSeriesSchema = new Schema<IPriceSeries>(
    {
        key: { type: String, required: true, unique: true },
        provider: { type: String, enum: ['yahoo', 'ibkr'], required: true },
        providerSymbol: { type: String, required: true },
        currency: String,
        exchangeName: String,
        exchangeTz: String,
        instrumentType: String,
        adjustment: { type: String, enum: ['split'], required: true, default: 'split' },
        bars: { type: Schema.Types.Mixed, default: [] }, // one array, no per-bar casting (hundreds per series)
        splits: { type: [new Schema({ d: { type: String, required: true }, ratio: { type: Number, required: true } }, { _id: false })], default: [] },
        dividends: { type: [new Schema({ d: { type: String, required: true }, amount: { type: Number, required: true } }, { _id: false })], default: [] },
        firstDate: String,
        lastDate: String,
        lastPrice: Number,
        lastPriceAt: Date,
        demo: Boolean,
        fetchedAt: Date,
        fullFetchedAt: Date,
        lastAttemptAt: Date,
        lastError: String,
        lastUpdate: { type: Schema.Types.Mixed },
    },
    { timestamps: true }
);

const compiled: Model<IPriceSeries> = (models?.PriceSeries as Model<IPriceSeries>) || model<IPriceSeries>('PriceSeries', PriceSeriesSchema);

export const PriceSeries: Model<IPriceSeries> = compiled;

export function priceSeriesModel(db: DbHandle): Model<IPriceSeries> {
    return modelOn(db, 'PriceSeries', PriceSeriesSchema, compiled);
}
