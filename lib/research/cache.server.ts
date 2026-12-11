// Read-through cache for public research data. A fresh copy is used until its time-to-live; when the source then
// fails, an older copy (up to `staleOkMs`) is returned and labelled stale; otherwise the caller records a gap.

import { connectToDatabase } from '@/database/mongoose';
import { researchCacheModel } from '@/database/models/research-cache.model';
import type { CacheState } from '@/lib/research/evidence';

export type Cached<T> = { ok: true; data: T; state: CacheState; retrievedAt: Date; warning: string | null } | { ok: false; error: string };

export type CacheStore = {
    get(key: string): Promise<{ data: unknown; retrievedAt: Date; expiresAt: Date } | null>;
    put(key: string, data: unknown, retrievedAt: Date, expiresAt: Date): Promise<void>;
};

export function mongoCacheStore(): CacheStore {
    return {
        async get(key) {
            const db = await connectToDatabase();
            return researchCacheModel(db).findOne({ key }).lean();
        },
        async put(key, data, retrievedAt, expiresAt) {
            const db = await connectToDatabase();
            await researchCacheModel(db).updateOne({ key }, { $set: { data, retrievedAt, expiresAt, purgeAt: new Date(retrievedAt.getTime() + 30 * 86_400_000) } }, { upsert: true });
        },
    };
}

export function memoryCacheStore(): CacheStore & { map: Map<string, { data: unknown; retrievedAt: Date; expiresAt: Date }> } {
    const map = new Map<string, { data: unknown; retrievedAt: Date; expiresAt: Date }>();
    return { map, async get(k) { return map.get(k) ?? null; }, async put(k, data, retrievedAt, expiresAt) { map.set(k, { data: JSON.parse(JSON.stringify(data)), retrievedAt, expiresAt }); } };
}

let defaultStore: CacheStore | null = null;
export const cacheStore = () => (defaultStore ??= mongoCacheStore());

export async function cached<T>(key: string, ttlMs: number, fetcher: () => Promise<T>, o: { force?: boolean; now?: Date; staleOkMs?: number; store?: CacheStore } = {}): Promise<Cached<T>> {
    const store = o.store ?? cacheStore();
    const now = o.now ?? new Date();
    const hit = await store.get(key).catch(() => null);
    if (hit && !o.force && hit.expiresAt > now) return { ok: true, data: hit.data as T, state: 'cached', retrievedAt: new Date(hit.retrievedAt), warning: null };
    try {
        const data = await fetcher();
        await store.put(key, data, now, new Date(now.getTime() + ttlMs)).catch(() => undefined);
        return { ok: true, data, state: 'fresh', retrievedAt: now, warning: null };
    } catch (e) {
        const msg = (e as Error).message;
        const staleOk = o.staleOkMs ?? 7 * 86_400_000;
        if (hit && now.getTime() - new Date(hit.retrievedAt).getTime() <= staleOk) return { ok: true, data: hit.data as T, state: 'stale', retrievedAt: new Date(hit.retrievedAt), warning: `${msg}; using the copy from ${new Date(hit.retrievedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC` };
        return { ok: false, error: msg };
    }
}
