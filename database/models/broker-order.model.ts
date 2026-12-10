import { Schema, Types, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// An actual order at the broker, as IBKR reports it. Never written by the user; kept after it stops being
// active, so it doubles as order history. Keyed by permId (stable across sessions and clients).
export interface IBrokerOrder extends Document {
    userId: string;
    accountId: string;
    permId: number;
    orderId?: number;
    clientId?: number;
    parentId?: number;
    instrumentId?: Types.ObjectId;
    conid?: number;
    symbol: string;
    currency: string;
    multiplier: number;
    action: string;
    orderType: string;
    totalQuantity?: number;
    filled?: number;
    remaining?: number;
    avgFillPrice?: number;
    lmtPrice?: number;
    auxPrice?: number;
    trailStopPrice?: number;
    trailingPercent?: number;
    tif?: string;
    goodTillDate?: string;
    outsideRth: boolean;
    ocaGroup?: string;
    hasConditions: boolean;
    conditions?: string;
    status: string;
    whyHeld?: string;
    active: boolean;
    firstSeenAt: Date;
    initialTrigger?: number; // stop/trail trigger when first seen: basis for original trade risk
    lastSeenAt: Date;
    lastSnapshotAt: Date;
    inactiveSince?: Date;
    statusHistory: { status: string; at: Date; filled?: number }[];
}

const BrokerOrderSchema = new Schema<IBrokerOrder>(
    {
        userId: { type: String, required: true },
        accountId: { type: String, required: true },
        permId: { type: Number, required: true },
        orderId: Number,
        clientId: Number,
        parentId: Number,
        instrumentId: { type: Schema.Types.ObjectId, ref: 'Instrument' },
        conid: Number,
        symbol: { type: String, required: true },
        currency: { type: String, required: true },
        multiplier: { type: Number, default: 1 },
        action: { type: String, required: true },
        orderType: { type: String, required: true },
        totalQuantity: Number,
        filled: Number,
        remaining: Number,
        avgFillPrice: Number,
        lmtPrice: Number,
        auxPrice: Number,
        trailStopPrice: Number,
        trailingPercent: Number,
        tif: String,
        goodTillDate: String,
        outsideRth: { type: Boolean, default: false },
        ocaGroup: String,
        hasConditions: { type: Boolean, default: false },
        conditions: String,
        status: { type: String, required: true },
        whyHeld: String,
        active: { type: Boolean, required: true },
        firstSeenAt: { type: Date, required: true },
        initialTrigger: Number,
        lastSeenAt: { type: Date, required: true },
        lastSnapshotAt: { type: Date, required: true },
        inactiveSince: Date,
        statusHistory: [{ _id: false, status: String, at: Date, filled: Number }],
    },
    { timestamps: false }
);

BrokerOrderSchema.index({ userId: 1, permId: 1 }, { unique: true });
BrokerOrderSchema.index({ userId: 1, active: 1 });

const compiled: Model<IBrokerOrder> = (models?.BrokerOrder as Model<IBrokerOrder>) || model<IBrokerOrder>('BrokerOrder', BrokerOrderSchema);
export const BrokerOrder = compiled;
export function brokerOrderModel(db: DbHandle): Model<IBrokerOrder> {
    return modelOn(db, 'BrokerOrder', BrokerOrderSchema, compiled);
}
