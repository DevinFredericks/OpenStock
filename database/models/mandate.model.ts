import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// A capital deployment mandate. Accounting is in lib/deploy/mandate.ts; this stores the configuration only.
export interface IMandate extends Document {
    userId: string;
    name: string;
    description: string;
    status: 'active' | 'paused' | 'closed';
    budget: number;
    baseCurrency: string;
    startDate: string; // YYYY-MM-DD
    horizonDays: number | null;
    minCashReserve: number;
    maxPositionPct: number | null;
    maxSectorPct: number | null;
    maxAggregateRiskPct: number | null;
    riskPerTrade: { basis: 'budget' | 'equity' | 'remaining' | 'fixed'; value: number };
    minRewardRisk: number | null;
    pacing: { daily: number | null; weekly: number | null };
    recycle: 'none' | 'cost' | 'proceeds';
    accountIds: string[]; // PortfolioAccount ids whose cash funds this mandate (one environment only)
    eligibleWatchlists: string[]; // 'starred' or named list ids; empty = any
    eligibleAssetTypes: string[]; // empty = any
    strategyProfileId: string | null;
    priority: number;
    createdAt: Date;
    updatedAt: Date;
}

const MandateSchema = new Schema<IMandate>(
    {
        userId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true, maxlength: 80 },
        description: { type: String, default: '', maxlength: 2000 },
        status: { type: String, enum: ['active', 'paused', 'closed'], default: 'active' },
        budget: { type: Number, required: true, min: 0 },
        baseCurrency: { type: String, required: true, match: /^[A-Z]{3}$/ },
        startDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
        horizonDays: { type: Number, default: null, min: 1 },
        minCashReserve: { type: Number, default: 0, min: 0 },
        maxPositionPct: { type: Number, default: null },
        maxSectorPct: { type: Number, default: null },
        maxAggregateRiskPct: { type: Number, default: null },
        riskPerTrade: { basis: { type: String, enum: ['budget', 'equity', 'remaining', 'fixed'], required: true }, value: { type: Number, required: true, min: 0 } },
        minRewardRisk: { type: Number, default: null },
        pacing: { daily: { type: Number, default: null }, weekly: { type: Number, default: null } },
        recycle: { type: String, enum: ['none', 'cost', 'proceeds'], default: 'cost' },
        accountIds: { type: [String], default: [] },
        eligibleWatchlists: { type: [String], default: [] },
        eligibleAssetTypes: { type: [String], default: [] },
        strategyProfileId: { type: String, default: null },
        priority: { type: Number, default: 100 },
    },
    { timestamps: true }
);
MandateSchema.index({ userId: 1, name: 1 }, { unique: true });

const compiled: Model<IMandate> = (models?.Mandate as Model<IMandate>) || model<IMandate>('Mandate', MandateSchema);
export const Mandate: Model<IMandate> = compiled;
export function mandateModel(db: DbHandle): Model<IMandate> {
    return modelOn(db, 'Mandate', MandateSchema, compiled);
}
