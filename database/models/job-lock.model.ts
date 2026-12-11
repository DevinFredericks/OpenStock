import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// A lease that stops two analysis jobs for the same user overlapping, across processes. It expires on its own
// (lockedUntil), so a crashed or sleeping process cannot hold it forever.
export interface IJobLock extends Document<string> {
    _id: string; // e.g. analysis:<userId>
    owner: string;
    lockedUntil: Date;
}

const JobLockSchema = new Schema<IJobLock>({ _id: { type: String, required: true }, owner: { type: String, required: true }, lockedUntil: { type: Date, required: true } }, { versionKey: false });

const compiled: Model<IJobLock> = (models?.JobLock as Model<IJobLock>) || model<IJobLock>('JobLock', JobLockSchema);
export const JobLock: Model<IJobLock> = compiled;
export function jobLockModel(db: DbHandle): Model<IJobLock> {
    return modelOn(db, 'JobLock', JobLockSchema, compiled);
}
