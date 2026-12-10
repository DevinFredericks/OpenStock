import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// What each sync or import did, for the error log in Settings. Kept 30 days.
export interface ISyncLog extends Document {
    userId: string;
    kind: 'snapshot' | 'flex' | 'reconcile' | 'config';
    ok: boolean;
    message: string;
    counts?: Record<string, number>;
    at: Date;
}

const SyncLogSchema = new Schema<ISyncLog>(
    {
        userId: { type: String, required: true },
        kind: { type: String, required: true },
        ok: { type: Boolean, required: true },
        message: { type: String, required: true, maxlength: 1000 },
        counts: { type: Schema.Types.Mixed },
        at: { type: Date, required: true, default: Date.now },
    },
    { timestamps: false, versionKey: false }
);

SyncLogSchema.index({ userId: 1, at: -1 });
SyncLogSchema.index({ at: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

const compiled: Model<ISyncLog> = (models?.SyncLog as Model<ISyncLog>) || model<ISyncLog>('SyncLog', SyncLogSchema);
export const SyncLog = compiled;
export function syncLogModel(db: DbHandle): Model<ISyncLog> {
    return modelOn(db, 'SyncLog', SyncLogSchema, compiled);
}
