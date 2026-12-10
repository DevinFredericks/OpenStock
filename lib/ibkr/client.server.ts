// Talks to the local read-only IBKR service. Server only: the token comes from the environment and is never
// returned to the browser, logged, or included in error messages. Every call has a timeout and never throws;
// an unreachable service is a normal state (TWS closed, service not started) and the app keeps working.

const BASE = (process.env.IBKR_SERVICE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const TOKEN = process.env.IBKR_SERVICE_TOKEN || '';

export const ibkrServiceConfigured = () => TOKEN.length >= 32;

// The service must be on this machine: refuse to send the token anywhere else.
function isLocal(url: string): boolean {
    try {
        const h = new URL(url).hostname;
        return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
    } catch {
        return false;
    }
}

export type ServiceResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

export async function callService<T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<ServiceResult<T>> {
    if (!ibkrServiceConfigured()) return { ok: false, status: 0, error: 'IBKR_SERVICE_TOKEN is not set in .env' };
    if (!isLocal(BASE)) return { ok: false, status: 0, error: 'IBKR_SERVICE_URL must point to this machine (127.0.0.1)' };
    try {
        const res = await fetch(`${BASE}${path}`, {
            method: init.method ?? 'GET',
            headers: { Authorization: `Bearer ${TOKEN}`, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
            body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
            cache: 'no-store',
            signal: AbortSignal.timeout(init.timeoutMs ?? 5000),
        });
        const text = await res.text();
        let data: unknown = null;
        try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
        if (!res.ok) {
            const msg = (data as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
            return { ok: false, status: res.status, error: String(msg).slice(0, 300) };
        }
        return { ok: true, data: data as T };
    } catch (e) {
        const name = (e as Error)?.name;
        return {
            ok: false,
            status: 0,
            error: name === 'TimeoutError' || name === 'AbortError' ? 'The IBKR service did not answer in time' : 'The IBKR service is not running (start it with: cd ibkr-service && uv run python -m mwt_ibkr)',
        };
    }
}

export type ServiceHealth = {
    service: string;
    readOnly: boolean;
    mock: boolean;
    connected: boolean;
    connectedAt: string | null;
    lastHeartbeat: string | null;
    lastError: string | null;
    reconnectAttempts: number;
    accounts: string[];
    environment: 'paper' | 'live' | 'unknown';
    lastSyncAt: string | null;
    lastSyncOk: boolean | null;
    lastSyncError: string | null;
    lastSnapshotId: string | null;
    lastSnapshotAt: string | null;
    nextSyncAt: string | null;
    settings: { host: string; port: number; client_id: number; auto_sync: boolean; sync_interval_minutes: number };
    flexConfigured: boolean;
    startedAt: string;
};

export type ServiceLog = { at: string; level: string; message: string };
