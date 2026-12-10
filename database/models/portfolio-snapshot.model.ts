import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Account value and holdings over time. One document per account per hour (the latest sync in that hour wins),
// so five-minute syncs don't flood the collection. This is the position history.
export interface IPortfolioSnapshot extends Document {
    userId: string;
    accountId: string;
    bucket: string; // YYYY-MM-DDTHH (UTC)
    takenAt: Date;
    snapshotId: string;
    source: 'ibkr' | 'mock';
    baseCurrency?: string;
    netLiquidation?: number;
    totalCash?: number;
    grossPositionValue?: number;
    unrealizedPnl?: number;
    realizedPnl?: number;
    positions: { conid: number; symbol: string; quantity: number; avgCost?: number; marketPrice?: number; marketValue?: number; currency: string }[];
}

const PortfolioSnapshotSchema = new Schema<IPortfolioSnapshot>(
    {
        userId: { type: String, required: true },
        accountId: { type: String, required: true },
        bucket: { type: String, required: true },
        takenAt: { type: Date, required: true },
        snapshotId: { type: String, required: true },
        source: { type: String, required: true },
        baseCurrency: String,
        netLiquidation: Number,
        totalCash: Number,
        grossPositionValue: Number,
        unrealizedPnl: Number,
        realizedPnl: Number,
        positions: [{ _id: false, conid: Number, symbol: String, quantity: Number, avgCost: Number, marketPrice: Number, marketValue: Number, currency: String }],
    },
    { timestamps: false, versionKey: false }
);

PortfolioSnapshotSchema.index({ userId: 1, accountId: 1, bucket: 1 }, { unique: true });
PortfolioSnapshotSchema.index({ userId: 1, takenAt: 1 });

const compiled: Model<IPortfolioSnapshot> =
    (models?.PortfolioSnapshot as Model<IPortfolioSnapshot>) || model<IPortfolioSnapshot>('PortfolioSnapshot', PortfolioSnapshotSchema);
export const PortfolioSnapshot = compiled;
export function portfolioSnapshotModel(db: DbHandle): Model<IPortfolioSnapshot> {
    return modelOn(db, 'PortfolioSnapshot', PortfolioSnapshotSchema, compiled);
}
