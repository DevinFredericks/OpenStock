'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { assignProfileToWatchlist, createProfileFromTemplate, saveAnalysisSettings } from '@/lib/actions/analysis.actions';
import { DEFAULT_SCREENING, SCREEN_IDS, SCREEN_LABELS, type ScreenThresholds } from '@/lib/analysis/screens';

export function TemplateButtons({ templates }: { templates: { key: string; name: string; description: string }[] }) {
    const router = useRouter();
    const [busy, setBusy] = useState<string | null>(null);
    const add = async (key: string) => {
        setBusy(key);
        const r = await createProfileFromTemplate(key);
        setBusy(null);
        if (!r.ok) return void toast.error(r.error);
        toast.success('Profile created from template');
        router.refresh();
    };
    return (
        <div className="grid gap-2 p-4 sm:grid-cols-2 lg:grid-cols-3">
            {templates.map((t) => (
                <button key={t.key} type="button" className="card p-3 text-start hover:border-brand/40" disabled={!!busy} onClick={() => void add(t.key)}>
                    <span className="block text-[13.5px] font-semibold text-foreground">{busy === t.key ? 'Adding…' : `+ ${t.name}`}</span>
                    <span className="block text-[12px] text-faint">{t.description}</span>
                </button>
            ))}
        </div>
    );
}

export function WatchlistProfiles({ watchlists, profiles, assigned }: { watchlists: { id: string; name: string }[]; profiles: { id: string; name: string }[]; assigned: Record<string, string> }) {
    const router = useRouter();
    const set = async (target: string, profileId: string) => {
        const r = await assignProfileToWatchlist(target, profileId || null);
        if (!r.ok) return void toast.error(r.error);
        router.refresh();
    };
    return (
        <table className="data-table">
            <thead><tr><th>Watchlist</th><th>Strategy profile</th></tr></thead>
            <tbody>
                {watchlists.map((w) => (
                    <tr key={w.id}>
                        <td>{w.name}</td>
                        <td>
                            <select className="tm-input max-w-xs" aria-label={`Profile for ${w.name}`} value={assigned[w.id] ?? ''} onChange={(e) => void set(w.id, e.target.value)}>
                                <option value="">None</option>
                                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

export type SettingsInitial = {
    historySource: string;
    benchmark: string;
    thresholds: Partial<Record<keyof ScreenThresholds, number>>;
    weights: Partial<Record<string, number>>;
    schedule: { enabled: boolean; calendar: string; preMarketMinutes: number | null; intradayEveryMinutes: number | null; postMarketMinutes: number | null };
};

export function AnalysisSettingsForm({ initial, calendars }: { initial: SettingsInitial; calendars: { id: string; name: string }[] }) {
    const router = useRouter();
    const str = (o: Record<string, number | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])) as Record<string, string>;
    const [f, setF] = useState({
        historySource: initial.historySource, benchmark: initial.benchmark, thresholds: str(initial.thresholds), weights: str(initial.weights),
        enabled: initial.schedule.enabled, calendar: initial.schedule.calendar,
        pre: initial.schedule.preMarketMinutes === null ? '' : String(initial.schedule.preMarketMinutes),
        intra: initial.schedule.intradayEveryMinutes === null ? '' : String(initial.schedule.intradayEveryMinutes),
        post: initial.schedule.postMarketMinutes === null ? '' : String(initial.schedule.postMarketMinutes),
    });
    const [busy, setBusy] = useState(false);
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const r = await saveAnalysisSettings({
            historySource: f.historySource, benchmark: f.benchmark, thresholds: f.thresholds, weights: f.weights,
            schedule: { enabled: f.enabled, calendar: f.calendar, preMarketMinutes: f.pre, intradayEveryMinutes: f.intra, postMarketMinutes: f.post },
        });
        setBusy(false);
        if (!r.ok) return void toast.error(r.error);
        toast.success('Analysis settings saved');
        router.refresh();
    };
    return (
        <form onSubmit={save} className="grid gap-4 p-4">
            <div className="grid gap-3 sm:grid-cols-3">
                <label className="tm-field">
                    <span className="form-label">History source</span>
                    <select className="tm-input" value={f.historySource} onChange={(e) => setF({ ...f, historySource: e.target.value })}>
                        <option value="auto">Automatic (Yahoo, IBKR when Yahoo cannot price it)</option>
                        <option value="yahoo">Yahoo only</option>
                        <option value="ibkr">IBKR only (needs market data subscriptions)</option>
                    </select>
                    <span className="tm-hint">One provider per instrument: series are never mixed.</span>
                </label>
                <label className="tm-field">
                    <span className="form-label">Default benchmark</span>
                    <input className="tm-input mono uppercase" value={f.benchmark} onChange={(e) => setF({ ...f, benchmark: e.target.value })} />
                    <span className="tm-hint">For relative strength; a strategy profile can set its own.</span>
                </label>
            </div>
            <fieldset className="grid gap-3 sm:grid-cols-5">
                <legend className="form-label sm:col-span-5">Schedule (runs in the terminal&apos;s server process; nothing runs while the computer sleeps)</legend>
                <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Scheduled runs on</label>
                <label className="tm-field">
                    <span className="form-label">Exchange calendar</span>
                    <select className="tm-input" value={f.calendar} onChange={(e) => setF({ ...f, calendar: e.target.value })}>{calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                </label>
                <label className="tm-field"><span className="form-label">Pre-market (min before open)</span><input className="tm-input num" inputMode="numeric" placeholder="off" value={f.pre} onChange={(e) => setF({ ...f, pre: e.target.value })} /></label>
                <label className="tm-field"><span className="form-label">Intraday every (min)</span><input className="tm-input num" inputMode="numeric" placeholder="off" value={f.intra} onChange={(e) => setF({ ...f, intra: e.target.value })} /></label>
                <label className="tm-field"><span className="form-label">Post-market (min after close)</span><input className="tm-input num" inputMode="numeric" placeholder="off" value={f.post} onChange={(e) => setF({ ...f, post: e.target.value })} /></label>
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-2">
                <div>
                    <span className="form-label">Default screener weights (0 = off)</span>
                    <div className="grid grid-cols-2 gap-2">
                        {SCREEN_IDS.map((id) => (
                            <label key={id} className="flex items-center justify-between gap-2 text-[12.5px]">
                                <span className="truncate text-muted-foreground">{SCREEN_LABELS[id]}</span>
                                <input className="tm-input w-20" inputMode="decimal" placeholder={String(DEFAULT_SCREENING.weights[id])} value={f.weights[id] ?? ''} onChange={(e) => setF({ ...f, weights: { ...f.weights, [id]: e.target.value } })} />
                            </label>
                        ))}
                    </div>
                </div>
                <div>
                    <span className="form-label">Default thresholds (fractions: 0.05 = 5%)</span>
                    <div className="grid grid-cols-2 gap-2">
                        {(Object.keys(DEFAULT_SCREENING.thresholds) as (keyof ScreenThresholds)[]).map((k) => (
                            <label key={k} className="flex items-center justify-between gap-2 text-[12.5px]">
                                <span className="truncate text-muted-foreground">{k}</span>
                                <input className="tm-input w-20" inputMode="decimal" placeholder={String(DEFAULT_SCREENING.thresholds[k])} value={f.thresholds[k] ?? ''} onChange={(e) => setF({ ...f, thresholds: { ...f.thresholds, [k]: e.target.value } })} />
                            </label>
                        ))}
                    </div>
                </div>
            </div>
            <div><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save analysis settings'}</button></div>
        </form>
    );
}
