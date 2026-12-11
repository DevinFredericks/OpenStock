import { Schema, Types, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';
import { PLAN_STATUSES, TIMEFRAMES, type PlanStatus, type Timeframe } from '@/lib/terminal/types';

// What the user intends to do with an instrument: planned levels and the reasoning. Never an order.
// One plan per instrument; history of changes is Phase 4 (recommendation tracking).
export interface IInvestmentPlan extends Document {
    userId: string;
    instrumentId: Types.ObjectId;
    dataSymbol?: string; // copied from the instrument so watchlist rows (keyed by symbol) can join cheaply
    status: PlanStatus;
    entryLow?: number;
    entryHigh?: number;
    stopLoss?: number;
    target?: number;
    timeframe?: Timeframe;
    thesis?: string;
    strategyProfileId?: string; // Phase 3: the strategy profile this plan follows
    lastAnalysisAt?: Date;
    createdAt: Date;
    updatedAt: Date;
}

const InvestmentPlanSchema = new Schema<IInvestmentPlan>(
    {
        userId: { type: String, required: true, index: true },
        instrumentId: { type: Schema.Types.ObjectId, required: true, ref: 'Instrument' },
        dataSymbol: { type: String, uppercase: true, trim: true },
        status: { type: String, enum: [...PLAN_STATUSES], required: true, default: 'idea' },
        entryLow: { type: Number, min: 0 },
        entryHigh: { type: Number, min: 0 },
        stopLoss: { type: Number, min: 0 },
        target: { type: Number, min: 0 },
        timeframe: { type: String, enum: [...TIMEFRAMES] },
        thesis: { type: String, trim: true, maxlength: 5000 },
        strategyProfileId: { type: String },
        lastAnalysisAt: { type: Date },
    },
    { timestamps: true }
);

InvestmentPlanSchema.index({ userId: 1, instrumentId: 1 }, { unique: true });
InvestmentPlanSchema.index({ userId: 1, dataSymbol: 1 });

const compiled: Model<IInvestmentPlan> =
    (models?.InvestmentPlan as Model<IInvestmentPlan>) || model<IInvestmentPlan>('InvestmentPlan', InvestmentPlanSchema);

export const InvestmentPlan: Model<IInvestmentPlan> = compiled;

export function investmentPlanModel(db: DbHandle): Model<IInvestmentPlan> {
    return modelOn(db, 'InvestmentPlan', InvestmentPlanSchema, compiled);
}
