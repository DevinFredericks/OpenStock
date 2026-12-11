import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// Which strategy profile applies to a watchlist. Kept apart from the upstream watchlist collections, which are not
// modified. targetId: 'starred' for the main watchlist, or a named list's id. (Plans and mandates carry their own
// strategyProfileId.)
export interface IProfileAssignment extends Document {
    userId: string;
    targetType: 'watchlist';
    targetId: string;
    profileId: string;
    createdAt: Date;
    updatedAt: Date;
}

const ProfileAssignmentSchema = new Schema<IProfileAssignment>(
    {
        userId: { type: String, required: true },
        targetType: { type: String, enum: ['watchlist'], required: true },
        targetId: { type: String, required: true },
        profileId: { type: String, required: true },
    },
    { timestamps: true }
);
ProfileAssignmentSchema.index({ userId: 1, targetType: 1, targetId: 1 }, { unique: true });

const compiled: Model<IProfileAssignment> = (models?.ProfileAssignment as Model<IProfileAssignment>) || model<IProfileAssignment>('ProfileAssignment', ProfileAssignmentSchema);
export const ProfileAssignment: Model<IProfileAssignment> = compiled;
export function profileAssignmentModel(db: DbHandle): Model<IProfileAssignment> {
    return modelOn(db, 'ProfileAssignment', ProfileAssignmentSchema, compiled);
}
