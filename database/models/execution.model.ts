import { Schema, Types, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// One fill at the broker. execId is IBKR's id, identical in the TWS API (execId) and Flex (ibExecID), so the
// two sources merge into one record: insert once, then fill in fields the other source adds (fxRateToBase).
export interface IExecution extends Document {
    userId: string;
    accountId: string;
    execId: string;
    permId?: number;
    instrumentId?: Types.ObjectId;
    conid?: number;
    symbol: string;
    currency: string;
    multiplier: number;
    side: 'BOT' | 'SLD';
    shares: number;
    price: number;
    time: Date;
    exchange?: string;
    commission?: number;
    commissionCurrency?: string;
    realizedPnl?: number;
    fxRateToBase?: number;
    sources: ('api' | 'flex')[];
}

const ExecutionSchema = new Schema<IExecution>(
    {
        userId: { type: String, required: true },
        accountId: { type: String, required: true },
        execId: { type: String, required: true },
        permId: Number,
        instrumentId: { type: Schema.Types.ObjectId, ref: 'Instrument' },
        conid: Number,
        symbol: { type: String, required: true },
        currency: { type: String, required: true },
        multiplier: { type: Number, default: 1 },
        side: { type: String, enum: ['BOT', 'SLD'], required: true },
        shares: { type: Number, required: true },
        price: { type: Number, required: true },
        time: { type: Date, required: true },
        exchange: String,
        commission: Number,
        commissionCurrency: String,
        realizedPnl: Number,
        fxRateToBase: Number,
        sources: { type: [String], default: [] },
    },
    { timestamps: true }
);

ExecutionSchema.index({ userId: 1, execId: 1 }, { unique: true });
ExecutionSchema.index({ userId: 1, conid: 1, time: 1 });

const compiled: Model<IExecution> = (models?.Execution as Model<IExecution>) || model<IExecution>('Execution', ExecutionSchema);
export const Execution = compiled;
export function executionModel(db: DbHandle): Model<IExecution> {
    return modelOn(db, 'Execution', ExecutionSchema, compiled);
}
