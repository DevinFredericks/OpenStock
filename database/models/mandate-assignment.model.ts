import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Links a position, an order (by IBKR permId) or a fill (by execId) to one mandate. The unique index on
// (userId, kind, ref) is what stops anything being counted in two mandates.
// A position assignment stores its cost when assigned: the mandate's opening balance for that holding.
export interface IMandateAssignment extends Document {
    userId: string;
    mandateId: string;
    kind: 'position' | 'order' | 'execution';
    ref: string;
    accountId: string | null;
    opening?: { asOf: Date; conid: number | null; instrumentId: string | null; quantity: number; costLocal: number; currency: string; costBase: number | null; fxRate: number | null };
    note?: string;
    createdAt: Date;
    updatedAt: Date;
}

const MandateAssignmentSchema = new Schema<IMandateAssignment>(
    {
        userId: { type: String, required: true },
        mandateId: { type: String, required: true, index: true },
        kind: { type: String, enum: ['position', 'order', 'execution'], required: true },
        ref: { type: String, required: true },
        accountId: { type: String, default: null },
        opening: { type: Schema.Types.Mixed },
        note: { type: String, maxlength: 500 },
    },
    { timestamps: true }
);
MandateAssignmentSchema.index({ userId: 1, kind: 1, ref: 1 }, { unique: true });

const compiled: Model<IMandateAssignment> = (models?.MandateAssignment as Model<IMandateAssignment>) || model<IMandateAssignment>('MandateAssignment', MandateAssignmentSchema);
export const MandateAssignment: Model<IMandateAssignment> = compiled;
export function mandateAssignmentModel(db: DbHandle): Model<IMandateAssignment> {
    return modelOn(db, 'MandateAssignment', MandateAssignmentSchema, compiled);
}
