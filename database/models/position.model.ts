import { Schema, Types, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// An actual holding, as entered by hand (source 'manual') or, later, imported from a broker (source 'ibkr').
// Prices are in the instrument's currency. plannedStop / plannedTarget are the user's own plan for the position,
// not broker orders; the UI labels them "Planned".
export interface IPosition extends Document {
    userId: string;
    accountId: Types.ObjectId;
    instrumentId: Types.ObjectId;
    source: 'manual' | 'ibkr';
    externalId?: string;
    status: 'open' | 'closed';
    quantity: number; // negative for a short
    avgCost: number;
    fees: number;
    openedAt?: Date;
    plannedStop?: number;
    plannedTarget?: number;
    // A price typed in by hand for things no feed prices (funds, bonds). Labelled "Manual" with its time.
    manualPrice?: number;
    manualPriceAt?: Date;
    exitPrice?: number;
    closedAt?: Date;
    notes?: string;
    // Broker-reported (source 'ibkr'). Written only by sync; the UI never edits them.
    broker?: {
        accountId: string;
        conid: number;
        marketPrice?: number;
        marketValue?: number;
        unrealizedPnl?: number;
        realizedPnl?: number;
        asOf: Date;
        snapshotId: string;
        source: 'ibkr' | 'mock';
    };
    // A manual position the user reconciled into a broker position: kept for its history, left out of totals.
    mergedIntoId?: Types.ObjectId;
    mergedAt?: Date;
    createdAt: Date;
    updatedAt: Date;
}

const PositionSchema = new Schema<IPosition>(
    {
        userId: { type: String, required: true, index: true },
        accountId: { type: Schema.Types.ObjectId, required: true, ref: 'PortfolioAccount' },
        instrumentId: { type: Schema.Types.ObjectId, required: true, ref: 'Instrument' },
        source: { type: String, enum: ['manual', 'ibkr'], required: true, default: 'manual' },
        externalId: { type: String, trim: true },
        status: { type: String, enum: ['open', 'closed'], required: true, default: 'open' },
        quantity: { type: Number, required: true },
        avgCost: { type: Number, required: true, min: 0 },
        fees: { type: Number, default: 0, min: 0 },
        openedAt: { type: Date },
        plannedStop: { type: Number, min: 0 },
        plannedTarget: { type: Number, min: 0 },
        manualPrice: { type: Number, min: 0 },
        manualPriceAt: { type: Date },
        exitPrice: { type: Number, min: 0 },
        closedAt: { type: Date },
        notes: { type: String, trim: true, maxlength: 2000 },
        broker: { type: Schema.Types.Mixed },
        mergedIntoId: { type: Schema.Types.ObjectId, ref: 'Position' },
        mergedAt: { type: Date },
    },
    { timestamps: true }
);

PositionSchema.index({ userId: 1, status: 1 });
PositionSchema.index({ userId: 1, instrumentId: 1 });
PositionSchema.index({ userId: 1, source: 1, externalId: 1 }, { unique: true, partialFilterExpression: { externalId: { $type: 'string' } } });

const compiled: Model<IPosition> = (models?.Position as Model<IPosition>) || model<IPosition>('Position', PositionSchema);

export const Position: Model<IPosition> = compiled;

export function positionModel(db: DbHandle): Model<IPosition> {
    return modelOn(db, 'Position', PositionSchema, compiled);
}
