import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Links a user to the IBKR accounts the local service reports, and records sync state.
// An IBKR account id can belong to one user only (unique index), so nobody else on the same app can claim it.
export interface IBrokerConnection extends Document {
    userId: string;
    provider: 'ibkr';
    accountIds: string[];
    environment: 'paper' | 'live' | 'unknown';
    source: 'ibkr' | 'mock';
    lastSnapshotId?: string;
    lastSnapshotAt?: Date; // takenAt of the last snapshot applied (ordering guard)
    lastSuccessAt?: Date;
    lastAttemptAt?: Date;
    lastError?: string;
    lastFlexImportAt?: Date;
    lastFlexRange?: string;
    warnings: string[];
    createdAt: Date;
    updatedAt: Date;
}

const BrokerConnectionSchema = new Schema<IBrokerConnection>(
    {
        userId: { type: String, required: true, unique: true },
        provider: { type: String, enum: ['ibkr'], default: 'ibkr' },
        accountIds: { type: [String], default: [] },
        environment: { type: String, enum: ['paper', 'live', 'unknown'], default: 'unknown' },
        source: { type: String, enum: ['ibkr', 'mock'], default: 'ibkr' },
        lastSnapshotId: String,
        lastSnapshotAt: Date,
        lastSuccessAt: Date,
        lastAttemptAt: Date,
        lastError: { type: String, maxlength: 500 },
        lastFlexImportAt: Date,
        lastFlexRange: String,
        warnings: { type: [String], default: [] },
    },
    { timestamps: true }
);

// Partial, not sparse: an empty array would otherwise be indexed and clash between users with no accounts yet
BrokerConnectionSchema.index({ accountIds: 1 }, { unique: true, partialFilterExpression: { 'accountIds.0': { $exists: true } } });

const compiled: Model<IBrokerConnection> =
    (models?.BrokerConnection as Model<IBrokerConnection>) || model<IBrokerConnection>('BrokerConnection', BrokerConnectionSchema);
export const BrokerConnection = compiled;
export function brokerConnectionModel(db: DbHandle): Model<IBrokerConnection> {
    return modelOn(db, 'BrokerConnection', BrokerConnectionSchema, compiled);
}
