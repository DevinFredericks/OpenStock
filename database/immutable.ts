import type { Schema } from 'mongoose';

// Write-once collections: any update is refused at the model layer, and deletion requires an explicit
// { allowPurge: true } option (used only for test cleanup and account deletion). Changes are recorded as new
// documents that reference the earlier one.
export class ImmutableRecordError extends Error {
    constructor(model: string, op: string) {
        super(`${model} records are immutable: ${op} is not allowed (record a new entry instead)`);
        this.name = 'ImmutableRecordError';
    }
}

const UPDATE_OPS = ['updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndReplace', 'replaceOne'] as const;
const DELETE_OPS = ['deleteOne', 'deleteMany', 'findOneAndDelete'] as const;

export function makeImmutable(schema: Schema, name: string): void {
    schema.pre('save', function (next) {
        if (!this.isNew) return next(new ImmutableRecordError(name, 'save of an existing document'));
        next();
    });
    for (const op of UPDATE_OPS) {
        schema.pre(op, function (next) {
            next(new ImmutableRecordError(name, op));
        });
    }
    for (const op of DELETE_OPS) {
        schema.pre(op, { document: false, query: true }, function (next) {
            const opts = (this as unknown as { getOptions(): Record<string, unknown> }).getOptions();
            if (opts.allowPurge === true) return next();
            next(new ImmutableRecordError(name, op));
        });
    }
    schema.pre('insertMany', function (next) { next(); });
}
