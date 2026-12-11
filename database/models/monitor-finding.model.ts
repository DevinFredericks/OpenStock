import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// What a monitor run found: deterministic threshold results plus an optional model summary. Briefings and the
// strategist read recent findings as evidence.
export interface IMonitorFinding extends Document {
    userId: string;
    monitorId: string;
    monitorName: string;
    at: Date;
    thresholds: { id: string; label: string; series: string; value: number | null; hit: boolean; asOf: string | null }[];
    summary: string | null;
    provider: string | null;
    demo: boolean;
    evidence: unknown[];
    gaps: unknown[];
    alerted: boolean;
}

const MonitorFindingSchema = new Schema<IMonitorFinding>(
    {
        userId: { type: String, required: true },
        monitorId: { type: String, required: true },
        monitorName: { type: String, required: true },
        at: { type: Date, required: true },
        thresholds: { type: Schema.Types.Mixed, default: () => [] },
        summary: { type: String, default: null },
        provider: { type: String, default: null },
        demo: { type: Boolean, default: false },
        evidence: { type: Schema.Types.Mixed, default: () => [] },
        gaps: { type: Schema.Types.Mixed, default: () => [] },
        alerted: { type: Boolean, default: false },
    },
    { versionKey: false, minimize: false }
);
MonitorFindingSchema.index({ userId: 1, at: -1 });
MonitorFindingSchema.index({ at: 1 }, { expireAfterSeconds: 180 * 86_400 });

const compiled: Model<IMonitorFinding> = (models?.MonitorFinding as Model<IMonitorFinding>) || model<IMonitorFinding>('MonitorFinding', MonitorFindingSchema);
export const MonitorFinding: Model<IMonitorFinding> = compiled;
export function monitorFindingModel(db: DbHandle): Model<IMonitorFinding> {
    return modelOn(db, 'MonitorFinding', MonitorFindingSchema, compiled);
}
