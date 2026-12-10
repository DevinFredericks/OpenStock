import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

export interface CashBalance {
    currency: string;
    amount: number;
}

// Where positions and cash live. Phase 1 has one 'manual' account per user; a read-only IBKR sync adds 'ibkr'
// accounts (externalId = the IBKR account id) without changing positions or totals.
export interface IPortfolioAccount extends Document {
    userId: string;
    name: string;
    type: 'manual' | 'ibkr';
    externalId?: string;
    cash: CashBalance[];
    cashUpdatedAt?: Date;
    isDefault: boolean;
    // Reported by IBKR for type 'ibkr' accounts. Values are in baseCurrency; null/absent = not reported.
    broker?: {
        baseCurrency?: string;
        environment?: 'paper' | 'live' | 'unknown';
        source?: 'ibkr' | 'mock';
        netLiquidation?: number;
        totalCash?: number;
        settledCash?: number;
        buyingPower?: number;
        availableFunds?: number;
        excessLiquidity?: number;
        grossPositionValue?: number;
        unrealizedPnl?: number;
        realizedPnl?: number;
        initMarginReq?: number;
        maintMarginReq?: number;
        fxRatesToBase?: Record<string, number>;
        asOf?: Date;
        snapshotId?: string;
        complete?: boolean;
    };
    createdAt: Date;
    updatedAt: Date;
}

const PortfolioAccountSchema = new Schema<IPortfolioAccount>(
    {
        userId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true, maxlength: 80 },
        type: { type: String, enum: ['manual', 'ibkr'], required: true, default: 'manual' },
        externalId: { type: String, trim: true },
        cash: [
            {
                _id: false,
                currency: { type: String, required: true, uppercase: true, match: /^[A-Z]{3}$/ },
                amount: { type: Number, required: true },
            },
        ],
        cashUpdatedAt: { type: Date },
        isDefault: { type: Boolean, default: false },
        broker: { type: Schema.Types.Mixed },
    },
    { timestamps: true }
);

PortfolioAccountSchema.index({ userId: 1, name: 1 }, { unique: true });
PortfolioAccountSchema.index({ userId: 1, type: 1, externalId: 1 });

const compiled: Model<IPortfolioAccount> =
    (models?.PortfolioAccount as Model<IPortfolioAccount>) || model<IPortfolioAccount>('PortfolioAccount', PortfolioAccountSchema);

export const PortfolioAccount: Model<IPortfolioAccount> = compiled;

export function portfolioAccountModel(db: DbHandle): Model<IPortfolioAccount> {
    return modelOn(db, 'PortfolioAccount', PortfolioAccountSchema, compiled);
}
