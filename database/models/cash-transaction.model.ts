import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Deposits, withdrawals, dividends, withholding tax, interest and fees from IBKR Flex. Keyed by transactionId.
// Deposits and withdrawals are what performance calculations subtract, so gains aren't confused with savings.
export interface ICashTransaction extends Document {
    userId: string;
    accountId: string;
    transactionId: string;
    kind: 'deposit' | 'withdrawal' | 'transfer' | 'dividend' | 'withholding_tax' | 'interest' | 'fee' | 'other';
    type?: string;
    amount: number;
    currency: string;
    fxRateToBase?: number;
    time: Date;
    description?: string;
    conid?: number;
    symbol?: string;
}

const CashTransactionSchema = new Schema<ICashTransaction>(
    {
        userId: { type: String, required: true },
        accountId: { type: String, required: true },
        transactionId: { type: String, required: true },
        kind: { type: String, required: true },
        type: String,
        amount: { type: Number, required: true },
        currency: { type: String, required: true },
        fxRateToBase: Number,
        time: { type: Date, required: true },
        description: String,
        conid: Number,
        symbol: String,
    },
    { timestamps: true }
);

CashTransactionSchema.index({ userId: 1, transactionId: 1 }, { unique: true });
CashTransactionSchema.index({ userId: 1, kind: 1, time: 1 });

const compiled: Model<ICashTransaction> =
    (models?.CashTransaction as Model<ICashTransaction>) || model<ICashTransaction>('CashTransaction', CashTransactionSchema);
export const CashTransaction = compiled;
export function cashTransactionModel(db: DbHandle): Model<ICashTransaction> {
    return modelOn(db, 'CashTransaction', CashTransactionSchema, compiled);
}
