// HTTP for research connectors: timeout, per-host pacing (to respect provider rate limits), and errors that name
// the provider without echoing keys. `http` is injectable for tests.

import { redact } from '@/lib/redact';

export type Http = (url: string, init?: RequestInit) => Promise<Response>;

export class SourceError extends Error {
    constructor(public source: string, message: string, public status: number | null = null) {
        super(redact(message));
        this.name = 'SourceError';
    }
}

const lastCall = new Map<string, number>();
// Minimum spacing per host: SEC asks for <10 requests/second; Finnhub free tier allows 60/minute.
const SPACING_MS: Record<string, number> = { 'data.sec.gov': 150, 'www.sec.gov': 150, 'finnhub.io': 1100, 'api.search.brave.com': 1100 };

async function pace(host: string) {
    const gap = SPACING_MS[host] ?? 0;
    if (!gap) return;
    const wait = (lastCall.get(host) ?? 0) + gap - Date.now();
    lastCall.set(host, Math.max(Date.now(), (lastCall.get(host) ?? 0) + gap));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

export async function getJson<T = unknown>(source: string, url: string, o: { http?: Http; headers?: Record<string, string>; timeoutMs?: number; method?: string; body?: string } = {}): Promise<T> {
    const text = await getText(source, url, o);
    try {
        return JSON.parse(text) as T;
    } catch {
        throw new SourceError(source, `${source} returned something that is not JSON`);
    }
}

export async function getText(source: string, url: string, o: { http?: Http; headers?: Record<string, string>; timeoutMs?: number; method?: string; body?: string } = {}): Promise<string> {
    const host = new URL(url).host;
    await pace(host);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 20_000);
    let res: Response;
    try {
        res = await (o.http ?? fetch)(url, { method: o.method ?? 'GET', headers: o.headers, body: o.body, signal: ctrl.signal, cache: 'no-store' });
    } catch (e) {
        throw new SourceError(source, (e as Error).name === 'AbortError' ? `${source} timed out` : `${source} could not be reached`);
    } finally {
        clearTimeout(timer);
    }
    if (!res.ok) {
        const why = res.status === 401 || res.status === 403 ? 'refused the request (key, plan or access policy)' : res.status === 429 ? 'rate limit reached' : `HTTP ${res.status}`;
        throw new SourceError(source, `${source}: ${why}`, res.status);
    }
    return res.text();
}
