// Notifications for completed briefings and monitor alerts. Email goes through the existing mail transport only
// when it is configured (NODEMAILER_EMAIL / NODEMAILER_PASSWORD) and the user enabled it; desktop notifications are
// queued in-app and shown by the browser if the user granted permission. Messages contain no account identifiers.

import mongoose from 'mongoose';
import { connectToDatabase } from '@/database/mongoose';
import { appNotificationModel } from '@/database/models/app-notification.model';
import { transporter } from '@/lib/nodemailer';
import { getAiSettings } from '@/lib/ai/client.server';
import { redact } from '@/lib/redact';

export type NotifyInput = { title: string; body: string; url: string | null; channels?: { email: boolean; desktop: boolean } };

export function emailAvailable(): boolean {
    return !!transporter;
}

async function emailOf(userId: string): Promise<string | null> {
    const db = await connectToDatabase();
    const native = db.connection?.db ?? mongoose.connection.db;
    if (!native) return null;
    const q = mongoose.isValidObjectId(userId) ? { $or: [{ id: userId }, { _id: new mongoose.Types.ObjectId(userId) }] } : { id: userId };
    const u = await native.collection('user').findOne<{ email?: string }>(q).catch(() => null);
    return u?.email ?? null;
}

export async function notifyUser(userId: string, n: NotifyInput): Promise<boolean> {
    const settings = await getAiSettings(userId);
    const wantEmail = (n.channels?.email ?? true) && settings.notifications.email;
    const wantDesktop = (n.channels?.desktop ?? true) && settings.notifications.desktop;
    const title = redact(n.title).slice(0, 200);
    const body = redact(n.body).slice(0, 2000);
    let sent = false;
    const db = await connectToDatabase();
    await appNotificationModel(db).create({ userId, title, body, url: n.url, desktop: wantDesktop, deliveredAt: null, readAt: null, createdAt: new Date() });
    sent = true;
    if (wantEmail && transporter) {
        const to = await emailOf(userId);
        if (to) {
            const base = (process.env.BETTER_AUTH_URL || 'http://localhost:3000').replace(/\/$/, '');
            await transporter.sendMail({ from: process.env.NODEMAILER_EMAIL, to, subject: `Market Wizards Terminal: ${title}`, text: `${body}\n\n${n.url ? `${base}${n.url}` : ''}\n\nResearch support only, not advice. The terminal never places orders.` }).catch((e: Error) => console.error('[notify] email failed', e.message));
        }
    }
    return sent;
}
