import { Schema, model, models, type Document, type Model } from 'mongoose';
import { modelOn, type DbHandle } from '@/database/request-connection';

// In-app notifications. The browser polls for undelivered ones and shows them with the desktop Notification API
// when the user has allowed it; they also appear in the app.
export interface IAppNotification extends Document {
    userId: string;
    title: string;
    body: string;
    url: string | null;
    desktop: boolean;
    deliveredAt: Date | null;
    readAt: Date | null;
    createdAt: Date;
}

const AppNotificationSchema = new Schema<IAppNotification>(
    {
        userId: { type: String, required: true },
        title: { type: String, required: true, maxlength: 200 },
        body: { type: String, default: '', maxlength: 2000 },
        url: { type: String, default: null },
        desktop: { type: Boolean, default: false },
        deliveredAt: { type: Date, default: null },
        readAt: { type: Date, default: null },
        createdAt: { type: Date, required: true },
    },
    { versionKey: false }
);
AppNotificationSchema.index({ userId: 1, createdAt: -1 });
AppNotificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 86_400 });

const compiled: Model<IAppNotification> = (models?.AppNotification as Model<IAppNotification>) || model<IAppNotification>('AppNotification', AppNotificationSchema);
export const AppNotification: Model<IAppNotification> = compiled;
export function appNotificationModel(db: DbHandle): Model<IAppNotification> {
    return modelOn(db, 'AppNotification', AppNotificationSchema, compiled);
}
