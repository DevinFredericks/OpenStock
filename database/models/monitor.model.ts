import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import type { MonitorConfig } from '@/lib/research/monitor-templates';

export interface IMonitor extends Document, Omit<MonitorConfig, never> {
    userId: string;
    enabled: boolean; // never true unless the user turns it on
    lastRunAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

const MonitorSchema = new Schema<IMonitor>(
    {
        userId: { type: String, required: true, index: true },
        templateKey: { type: String, default: null },
        name: { type: String, required: true, maxlength: 80 },
        description: { type: String, default: '', maxlength: 500 },
        enabled: { type: Boolean, default: false },
        symbols: { type: [String], default: [] },
        macroSeries: { type: [String], default: [] },
        keywords: { type: [String], default: [] },
        thresholds: { type: Schema.Types.Mixed, default: () => [] },
        sources: { news: { type: Boolean, default: true }, filings: { type: Boolean, default: false }, web: { type: Boolean, default: false } },
        prompt: { type: String, default: '', maxlength: 2000 },
        schedule: { type: String, enum: ['with_briefings', 'daily', 'weekly', 'manual'], default: 'with_briefings' },
        alerts: { email: { type: Boolean, default: false }, desktop: { type: Boolean, default: false } },
        lastRunAt: { type: Date, default: null },
    },
    { timestamps: true, minimize: false }
);

const compiled: Model<IMonitor> = (models?.Monitor as Model<IMonitor>) || model<IMonitor>('Monitor', MonitorSchema);
export const Monitor: Model<IMonitor> = compiled;
export function monitorModel(db: DbHandle): Model<IMonitor> {
    return modelOn(db, 'Monitor', MonitorSchema, compiled);
}
