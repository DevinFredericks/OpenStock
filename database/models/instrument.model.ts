import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import { ASSET_TYPES, type AssetType } from '@/lib/terminal/types';

// A tradable thing, per user. Identified by asset type + symbol + exchange + currency, never by ticker alone:
// SAP on XETRA in EUR and SAP on NYSE in USD are two instruments. `dataSymbol` is the symbol a quote provider
// prices it under (Finnhub "SAP.DE", Yahoo "2222.SR"); it may be empty for things no feed covers.
export interface IInstrument extends Document {
    userId: string;
    assetType: AssetType;
    symbol: string;
    exchange: string;
    currency: string;
    name: string;
    dataSymbol?: string;
    isin?: string;
    figi?: string;
    ibkrConid?: number; // reserved for the read-only IBKR sync
    multiplier: number; // 100 for most US equity options; 1 for shares
    sector?: string; // IBKR industry, or Finnhub industry
    createdAt: Date;
    updatedAt: Date;
}

const InstrumentSchema = new Schema<IInstrument>(
    {
        userId: { type: String, required: true, index: true },
        assetType: { type: String, enum: [...ASSET_TYPES], required: true },
        symbol: { type: String, required: true, uppercase: true, trim: true, maxlength: 40 },
        exchange: { type: String, required: true, uppercase: true, trim: true, maxlength: 20 },
        currency: { type: String, required: true, uppercase: true, trim: true, match: /^[A-Z]{3}$/ },
        name: { type: String, trim: true, maxlength: 160, default: '' },
        dataSymbol: { type: String, uppercase: true, trim: true, maxlength: 40 },
        isin: { type: String, uppercase: true, trim: true, match: /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/ },
        figi: { type: String, uppercase: true, trim: true, maxlength: 12 },
        ibkrConid: { type: Number },
        multiplier: { type: Number, default: 1, min: 0 },
        sector: { type: String, trim: true, maxlength: 80 },
    },
    { timestamps: true }
);

InstrumentSchema.index({ userId: 1, assetType: 1, symbol: 1, exchange: 1, currency: 1 }, { unique: true });
InstrumentSchema.index({ userId: 1, dataSymbol: 1 });
InstrumentSchema.index({ userId: 1, ibkrConid: 1 });

const compiled: Model<IInstrument> = (models?.Instrument as Model<IInstrument>) || model<IInstrument>('Instrument', InstrumentSchema);

export const Instrument: Model<IInstrument> = compiled;

export function instrumentModel(db: DbHandle): Model<IInstrument> {
    return modelOn(db, 'Instrument', InstrumentSchema, compiled);
}
