import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// What the terminal knew at a point in time (the versioned investment context), kept so a later recommendation
// (Phase 4) can be judged against the information available then. Immutable once written.
export interface IContextSnapshot extends Document {
    userId: string;
    schemaVersion: string;
    generatedAt: Date;
    trigger: string;
    runId: string | null;
    sha256: string;
    context: unknown;
    createdAt: Date;
}

const ContextSnapshotSchema = new Schema<IContextSnapshot>(
    {
        userId: { type: String, required: true },
        schemaVersion: { type: String, required: true },
        generatedAt: { type: Date, required: true },
        trigger: { type: String, required: true },
        runId: { type: String, default: null },
        sha256: { type: String, required: true },
        context: { type: Schema.Types.Mixed, required: true },
    },
    { timestamps: { createdAt: true, updatedAt: false }, minimize: false }
);
ContextSnapshotSchema.index({ userId: 1, generatedAt: -1 });

const compiled: Model<IContextSnapshot> = (models?.ContextSnapshot as Model<IContextSnapshot>) || model<IContextSnapshot>('ContextSnapshot', ContextSnapshotSchema);
export const ContextSnapshot: Model<IContextSnapshot> = compiled;
export function contextSnapshotModel(db: DbHandle): Model<IContextSnapshot> {
    return modelOn(db, 'ContextSnapshot', ContextSnapshotSchema, compiled);
}
