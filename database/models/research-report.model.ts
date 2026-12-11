import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import { makeImmutable } from '@/database/immutable';
import type { Evidence, EvidenceGap } from '@/lib/research/evidence';

// A completed research run, written once when it finishes. A run that did not finish every required step is
// stored as `incomplete` and is never shown as complete.
export type TaskRecord = {
    task: string;
    symbol: string | null;
    provider: string;
    model: string;
    cached: boolean;
    demo: boolean;
    ok: boolean;
    error: string | null;
    output: unknown;
    flags: string[];
    inputTokens: number;
    outputTokens: number;
    costUsd: number | null;
};

export interface IResearchReport extends Document {
    userId: string;
    jobId: string | null;
    kind: 'research' | 'briefing';
    mode: string; // asset, watchlist, portfolio, thesis, stop_review, compare, discover, custom, task, or briefing kind
    title: string;
    request: Record<string, unknown>;
    status: 'complete' | 'incomplete';
    incompleteReason: string | null;
    depth: 'quick' | 'comprehensive';
    demo: boolean;
    promptVersion: string;
    regime: Record<string, unknown> | null;
    evidence: Evidence[];
    gaps: EvidenceGap[];
    tasks: TaskRecord[];
    sections: Record<string, unknown>; // briefing sections or mode-specific output, already verified
    recommendationIds: string[];
    discoveries: { symbol: string; reason: string; evidenceIds: string[]; priority: string }[];
    flags: string[];
    usage: { calls: number; cachedCalls: number; inputTokens: number; outputTokens: number; costUsd: number | null; external: boolean };
    contextHash: string | null;
    previousReportId: string | null;
    startedAt: Date;
    finishedAt: Date;
}

const ResearchReportSchema = new Schema<IResearchReport>(
    {
        userId: { type: String, required: true },
        jobId: { type: String, default: null },
        kind: { type: String, enum: ['research', 'briefing'], required: true },
        mode: { type: String, required: true },
        title: { type: String, required: true },
        request: { type: Schema.Types.Mixed, default: {} },
        status: { type: String, enum: ['complete', 'incomplete'], required: true },
        incompleteReason: { type: String, default: null },
        depth: { type: String, enum: ['quick', 'comprehensive'], required: true },
        demo: { type: Boolean, required: true },
        promptVersion: { type: String, required: true },
        regime: { type: Schema.Types.Mixed, default: null },
        evidence: { type: Schema.Types.Mixed, default: () => [] },
        gaps: { type: Schema.Types.Mixed, default: () => [] },
        tasks: { type: Schema.Types.Mixed, default: () => [] },
        sections: { type: Schema.Types.Mixed, default: {} },
        recommendationIds: { type: [String], default: [] },
        discoveries: { type: Schema.Types.Mixed, default: () => [] },
        flags: { type: [String], default: [] },
        usage: { type: Schema.Types.Mixed, required: true },
        contextHash: { type: String, default: null },
        previousReportId: { type: String, default: null },
        startedAt: { type: Date, required: true },
        finishedAt: { type: Date, required: true },
    },
    { versionKey: false, minimize: false }
);
ResearchReportSchema.index({ userId: 1, kind: 1, finishedAt: -1 });
ResearchReportSchema.index({ jobId: 1 }, { unique: true, partialFilterExpression: { jobId: { $type: 'string' } } });
makeImmutable(ResearchReportSchema, 'ResearchReport');

const compiled: Model<IResearchReport> = (models?.ResearchReport as Model<IResearchReport>) || model<IResearchReport>('ResearchReport', ResearchReportSchema);
export const ResearchReport: Model<IResearchReport> = compiled;
export function researchReportModel(db: DbHandle): Model<IResearchReport> {
    return modelOn(db, 'ResearchReport', ResearchReportSchema, compiled);
}
