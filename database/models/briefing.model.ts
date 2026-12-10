import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// A daily investment briefing. Written by the Phase 3 scheduled job; Phase 1 only reads the latest one.
// provider/aiModel record which AI wrote it (gemini, ollama, ...), so briefings stay comparable across providers.
export interface IBriefing extends Document {
    userId: string;
    title: string;
    body: string; // markdown
    provider?: string;
    aiModel?: string;
    sources?: { title: string; url?: string }[];
    generatedAt: Date;
    createdAt: Date;
}

const BriefingSchema = new Schema<IBriefing>(
    {
        userId: { type: String, required: true },
        title: { type: String, required: true, trim: true, maxlength: 200 },
        body: { type: String, required: true },
        provider: { type: String, trim: true },
        aiModel: { type: String, trim: true },
        sources: [{ _id: false, title: { type: String, required: true }, url: { type: String } }],
        generatedAt: { type: Date, required: true },
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

BriefingSchema.index({ userId: 1, generatedAt: -1 });

const compiled: Model<IBriefing> = (models?.Briefing as Model<IBriefing>) || model<IBriefing>('Briefing', BriefingSchema);

export const Briefing: Model<IBriefing> = compiled;

export function briefingModel(db: DbHandle): Model<IBriefing> {
    return modelOn(db, 'Briefing', BriefingSchema, compiled);
}
