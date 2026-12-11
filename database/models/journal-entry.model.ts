import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// The investment journal: the user's own record of decisions, reasons, thesis changes, lessons and links to fills.
// Separate from research (immutable reports and recommendations) and from transactions (broker data). Entries are
// the user's notes and can be edited; each edit keeps the previous text in `revisions`.
export const JOURNAL_KINDS = ['decision', 'note', 'thesis_change', 'lesson', 'execution'] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];

export interface IJournalEntry extends Document {
    userId: string;
    kind: JournalKind;
    title: string;
    body: string;
    symbol: string | null;
    recommendationId: string | null;
    decision: 'accept' | 'reject' | 'modify' | 'defer' | null;
    planId: string | null;
    executionIds: string[];
    tags: string[];
    revisions: { at: Date; title: string; body: string }[];
    createdAt: Date;
    updatedAt: Date;
}

const JournalEntrySchema = new Schema<IJournalEntry>(
    {
        userId: { type: String, required: true },
        kind: { type: String, enum: JOURNAL_KINDS, required: true },
        title: { type: String, required: true, maxlength: 200 },
        body: { type: String, default: '', maxlength: 20_000 },
        symbol: { type: String, default: null },
        recommendationId: { type: String, default: null },
        decision: { type: String, enum: ['accept', 'reject', 'modify', 'defer', null], default: null },
        planId: { type: String, default: null },
        executionIds: { type: [String], default: [] },
        tags: { type: [String], default: [] },
        revisions: { type: [{ _id: false, at: Date, title: String, body: String }], default: [] },
    },
    { timestamps: true }
);
JournalEntrySchema.index({ userId: 1, createdAt: -1 });
JournalEntrySchema.index({ userId: 1, symbol: 1, createdAt: -1 });

const compiled: Model<IJournalEntry> = (models?.JournalEntry as Model<IJournalEntry>) || model<IJournalEntry>('JournalEntry', JournalEntrySchema);
export const JournalEntry: Model<IJournalEntry> = compiled;
export function journalEntryModel(db: DbHandle): Model<IJournalEntry> {
    return modelOn(db, 'JournalEntry', JournalEntrySchema, compiled);
}
