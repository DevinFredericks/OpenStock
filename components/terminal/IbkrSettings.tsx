'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { LocalTime } from '@/components/terminal/DataStatus';
import {
    getIbkrServiceLogs,
    importIbkrFlex,
    linkIbkrAccounts,
    saveIbkrSettings,
    syncIbkrNow,
    testIbkrConnection,
    unlinkIbkrAccount,
} from '@/lib/actions/ibkr.actions';
import type { BrokerStatus } from '@/lib/ibkr/view.server';
import { cn } from '@/lib/utils';

type Log = { id: string; kind: string; ok: boolean; message: string; at: string };

const ENV_BY_PORT: Record<string, string> = { '7497': 'TWS paper', '7496': 'TWS live', '4002': 'IB Gateway paper', '4001': 'IB Gateway live' };

export default function IbkrSettings({ status, logs }: { status: BrokerStatus; logs: Log[] }) {
    const router = useRouter();
    const s = status.service;
    const [form, setForm] = useState({
        host: s?.settings.host ?? '127.0.0.1',
        port: String(s?.settings.port ?? 7497),
        clientId: String(s?.settings.client_id ?? 17),
        autoSync: s?.settings.auto_sync ?? true,
        intervalMinutes: String(s?.settings.sync_interval_minutes ?? 5),
    });
    const [busy, setBusy] = useState<string | null>(null);
    const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
    const [serviceLog, setServiceLog] = useState<{ at: string; level: string; message: string }[] | null>(null);
    const reported = s?.accounts ?? [];
    const unlinkedReported = reported.filter((a) => !status.linkedAccounts.includes(a));
    const [chosen, setChosen] = useState<string[]>(unlinkedReported);

    const act = async (key: string, fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>) => {
        setBusy(key);
        const res = await fn();
        setBusy(null);
        if (!res.ok) toast.error(res.error);
        else toast.success(res.message ?? 'Done');
        router.refresh();
        return res;
    };

    const settings = { ...form };

    return (
        <div className="flex flex-col divide-y divide-line">
            {/* Status */}
            <section className="grid gap-3 p-4 text-[13px] sm:grid-cols-2 xl:grid-cols-4" aria-label="IBKR status">
                <div>
                    <p className="kicker">Local service</p>
                    <p className={cn('mt-1 font-medium', s ? 'text-up' : 'text-down')}>{s ? `Running${s.mock ? ' (MOCK: demo data)' : ''}` : 'Not reachable'}</p>
                    {!s && <p className="mt-0.5 text-[12px] text-faint">{status.serviceConfigured ? status.serviceError : 'IBKR_SERVICE_TOKEN is not set in .env'}</p>}
                </div>
                <div>
                    <p className="kicker">TWS / IB Gateway</p>
                    <p className={cn('mt-1 font-medium', s?.connected ? 'text-up' : 'text-down')}>{s ? (s.connected ? 'Connected, read-only' : 'Not connected') : '—'}</p>
                    {s && !s.connected && s.lastError && <p className="mt-0.5 text-[12px] text-faint">{s.lastError}{s.reconnectAttempts ? ` · retry ${s.reconnectAttempts}` : ''}</p>}
                    {s?.connected && <p className="mt-0.5 text-[12px] text-faint">Since <LocalTime iso={s.connectedAt} /></p>}
                </div>
                <div>
                    <p className="kicker">Environment</p>
                    <p className={cn('mt-1 font-medium', status.environment === 'live' || s?.environment === 'live' ? 'text-warn' : 'text-foreground')}>
                        {(s?.environment ?? status.environment) === 'live' ? 'LIVE account' : (s?.environment ?? status.environment) === 'paper' ? 'Paper account' : 'Unknown'}
                    </p>
                    <p className="mt-0.5 text-[12px] text-faint">Paper accounts start with D (e.g. DU…)</p>
                </div>
                <div>
                    <p className="kicker">Last successful sync (this app)</p>
                    <p className="mt-1 font-medium text-foreground"><LocalTime iso={status.lastSuccessAt} fallback="Never" /></p>
                    <p className={cn('mt-0.5 text-[12px]', status.dataStatus === 'stale' ? 'text-warn' : 'text-faint')}>
                        {status.dataStatus === 'stale' ? 'Stale' : status.dataStatus === 'never' ? 'No data yet' : 'Fresh'}
                        {s?.nextSyncAt && <> · next <LocalTime iso={s.nextSyncAt} /></>}
                    </p>
                </div>
            </section>

            {status.lastError && (
                <p className="px-4 py-3 text-[12.5px] text-warn">Last error: {status.lastError}{status.lastSuccessAt ? ' · the last successful data is still shown' : ''}</p>
            )}
            {status.warnings.length > 0 && (
                <details className="px-4 py-3 text-[12.5px]">
                    <summary className="cursor-pointer text-warn">{status.warnings.length} warning(s) from the last sync</summary>
                    <ul className="mt-2 list-disc pl-5 text-faint">{status.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                </details>
            )}

            {/* Connection settings */}
            <form
                className="grid gap-4 p-4 sm:grid-cols-2 xl:grid-cols-5"
                onSubmit={(e) => { e.preventDefault(); void act('save', () => saveIbkrSettings(settings)); }}
                aria-label="Connection settings"
            >
                <label className="tm-field">
                    <span className="form-label">Host</span>
                    <input className="tm-input mono" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} required />
                    <span className="tm-hint">This Mac only (127.0.0.1)</span>
                </label>
                <label className="tm-field">
                    <span className="form-label">Port</span>
                    <input className="tm-input num" type="number" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} required />
                    <span className="tm-hint">{ENV_BY_PORT[form.port] ?? 'Custom port'} · 7497/7496 TWS, 4002/4001 Gateway</span>
                </label>
                <label className="tm-field">
                    <span className="form-label">Client ID</span>
                    <input className="tm-input num" type="number" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} required />
                    <span className="tm-hint">Unique per API connection</span>
                </label>
                <label className="tm-field">
                    <span className="form-label">Sync every (minutes)</span>
                    <input className="tm-input num" type="number" min={1} max={1440} value={form.intervalMinutes} onChange={(e) => setForm({ ...form, intervalMinutes: e.target.value })} required />
                    <label className="mt-1 flex items-center gap-2 text-[12.5px] text-muted-foreground">
                        <input type="checkbox" checked={form.autoSync} onChange={(e) => setForm({ ...form, autoSync: e.target.checked })} /> Automatic sync
                    </label>
                </label>
                <div className="flex flex-wrap items-start gap-2 xl:pt-6">
                    <button
                        type="button"
                        className="btn btn-ghost"
                        disabled={!!busy}
                        onClick={async () => {
                            setBusy('test');
                            const r = await testIbkrConnection(settings);
                            setBusy(null);
                            setTestResult(r.ok ? { ok: true, text: `${r.message ?? 'Connected'}${r.data?.accounts.length ? ` · accounts ${r.data.accounts.join(', ')}` : ''}` } : { ok: false, text: r.error });
                        }}
                    >{busy === 'test' ? 'Testing…' : 'Test connection'}</button>
                    <button type="submit" className="btn btn-primary" disabled={!!busy}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
                </div>
                {testResult && <p className={cn('text-[12.5px] sm:col-span-2 xl:col-span-5', testResult.ok ? 'text-up' : 'text-down')} role="status">{testResult.text}</p>}
            </form>

            {/* Accounts */}
            <section className="flex flex-col gap-3 p-4 text-[13px]" aria-label="Accounts">
                <div>
                    <h3 className="font-semibold text-foreground">Accounts</h3>
                    <p className="text-[12.5px] text-faint">Link the accounts this IBKR login reports. A linked account belongs to you only; unlinking hides its data without deleting it.</p>
                </div>
                {status.linkedAccounts.length > 0 && (
                    <ul className="flex flex-wrap gap-2">
                        {status.linkedAccounts.map((a) => (
                            <li key={a} className="pill h-7 gap-2 px-2.5">
                                <span className="mono">{a}</span>
                                <button type="button" className="text-[11.5px] text-down" disabled={!!busy} onClick={() => { if (confirm(`Unlink ${a}? Its data is kept but hidden.`)) void act('unlink', () => unlinkIbkrAccount(a)); }}>Unlink</button>
                            </li>
                        ))}
                    </ul>
                )}
                {unlinkedReported.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-3">
                        {unlinkedReported.map((a) => (
                            <label key={a} className="flex items-center gap-2">
                                <input type="checkbox" checked={chosen.includes(a)} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, a] : c.filter((x) => x !== a)))} />
                                <span className="mono">{a}</span>
                            </label>
                        ))}
                        <button type="button" className="btn btn-primary" disabled={!!busy || chosen.length === 0} onClick={() => void act('link', () => linkIbkrAccounts(chosen))}>{busy === 'link' ? 'Linking…' : 'Link selected'}</button>
                    </div>
                ) : (
                    !status.linkedAccounts.length && <p className="text-[12.5px] text-faint">{s?.connected ? 'The session reports no accounts yet.' : 'Connect TWS or IB Gateway to see your accounts.'}</p>
                )}
            </section>

            {/* Sync and history */}
            <section className="flex flex-col gap-3 p-4 text-[13px]" aria-label="Sync and history">
                <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className="btn btn-primary" disabled={!!busy || !status.linkedAccounts.length} onClick={() => void act('sync', syncIbkrNow)}>{busy === 'sync' ? 'Syncing…' : 'Sync now'}</button>
                    <button type="button" className="btn btn-ghost" disabled={!!busy || !status.linkedAccounts.length || !(s?.flexConfigured || s?.mock)} onClick={() => void act('flex', importIbkrFlex)}>{busy === 'flex' ? 'Importing…' : 'Import history (Flex)'}</button>
                    <span className="text-[12.5px] text-faint">
                        {s?.mock ? 'Mock mode: imports a demo Flex statement. ' : !s?.flexConfigured ? 'Flex not configured: set IBKR_FLEX_TOKEN and IBKR_FLEX_QUERY_ID in ibkr-service/.env. ' : ''}
                        {status.lastFlexImportAt ? <>Last import <LocalTime iso={status.lastFlexImportAt} /> ({status.lastFlexRange})</> : 'History not imported yet'}
                    </span>
                </div>
                <p className="text-[12.5px] text-faint">Read-only: this app and its service can&apos;t place, modify or cancel orders. Imports are idempotent: repeating one adds nothing.</p>
            </section>

            {/* Logs */}
            <section className="flex flex-col gap-2 p-4 text-[12.5px]" aria-label="Sync log">
                <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[13px] font-semibold text-foreground">Sync log</h3>
                    <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={async () => { const r = await getIbkrServiceLogs(); if (r.ok) setServiceLog(r.data ?? []); else toast.error(r.error); }}>Show service log</button>
                </div>
                {logs.length === 0 ? <p className="text-faint">Nothing yet.</p> : (
                    <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
                        {logs.map((l) => (
                            <li key={l.id} className="flex gap-3">
                                <span className="w-36 shrink-0 text-faint"><LocalTime iso={l.at} /></span>
                                <span className={cn('w-16 shrink-0', l.ok ? 'text-up' : 'text-down')}>{l.ok ? l.kind : `${l.kind} ✕`}</span>
                                <span className="text-muted-foreground">{l.message}</span>
                            </li>
                        ))}
                    </ul>
                )}
                {serviceLog && (
                    <ul className="mt-2 flex max-h-64 flex-col gap-1 overflow-y-auto rounded-[10px] bg-hover/50 p-2 font-mono text-[11.5px]">
                        {serviceLog.length === 0 && <li className="text-faint">Service log is empty</li>}
                        {[...serviceLog].reverse().map((l, i) => (
                            <li key={i} className={cn(l.level === 'error' ? 'text-down' : l.level === 'warn' ? 'text-warn' : 'text-muted-foreground')}>
                                <LocalTime iso={l.at} /> · {l.message}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
}
