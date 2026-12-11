'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { deleteProfile, saveProfile } from '@/lib/actions/analysis.actions';
import { SCREEN_IDS, SCREEN_LABELS, DEFAULT_SCREENING, type ScreenThresholds } from '@/lib/analysis/screens';
import { TREND_LABELS, type TrendLabel } from '@/lib/analysis/evaluate';
import type { StrategyProfileData } from '@/lib/strategy/profiles';
import { TIMEFRAMES, TIMEFRAME_LABELS } from '@/lib/terminal/types';

const TRENDS: TrendLabel[] = ['strong_uptrend', 'uptrend', 'sideways', 'downtrend', 'strong_downtrend'];
const p100 = (v: number | null | undefined) => (typeof v === 'number' ? String(+(v * 100).toFixed(4)) : '');

export default function ProfileEditor({ id, profile }: { id: string; profile: StrategyProfileData }) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [f, setF] = useState(() => ({
        name: profile.name, description: profile.description, timeframe: profile.timeframe, benchmark: profile.benchmark,
        allowedTrends: profile.technical.allowedTrends, maxVol: p100(profile.technical.maxAnnualVolatility),
        thresholds: Object.fromEntries(Object.entries(profile.technical.thresholds).map(([k, v]) => [k, String(v)])) as Record<string, string>,
        weights: Object.fromEntries(Object.entries(profile.technical.weights).map(([k, v]) => [k, String(v)])) as Record<string, string>,
        maxPositionPct: p100(profile.constraints.maxPositionPct), maxSectorPct: p100(profile.constraints.maxSectorPct), maxPortfolioRiskPct: p100(profile.constraints.maxPortfolioRiskPct),
        riskPerTradePct: p100(profile.risk.riskPerTradePct), minRewardRisk: String(profile.risk.minRewardRisk), requireStop: profile.risk.requireStop,
        fundamental: profile.fundamentalCriteria.join('\n'), qualitative: profile.qualitativeCriteria.join('\n'),
    }));

    const save = async () => {
        setBusy(true);
        const res = await saveProfile(id, {
            name: f.name, description: f.description, timeframe: f.timeframe, benchmark: f.benchmark,
            technical: { allowedTrends: f.allowedTrends, maxAnnualVolatility: f.maxVol === '' ? null : f.maxVol, thresholds: f.thresholds, weights: f.weights },
            constraints: { maxPositionPct: f.maxPositionPct, maxSectorPct: f.maxSectorPct, maxPortfolioRiskPct: f.maxPortfolioRiskPct },
            risk: { riskPerTradePct: f.riskPerTradePct, minRewardRisk: f.minRewardRisk, requireStop: f.requireStop },
            fundamentalCriteria: f.fundamental.split('\n'), qualitativeCriteria: f.qualitative.split('\n'),
        });
        setBusy(false);
        if (!res.ok) return void toast.error(res.error);
        toast.success('Profile saved');
        setOpen(false);
        router.refresh();
    };
    const remove = async () => {
        if (!confirm(`Delete "${profile.name}"? Plans, watchlists and mandates using it are detached; nothing else is deleted.`)) return;
        const res = await deleteProfile(id);
        if (!res.ok) return void toast.error(res.error);
        router.refresh();
    };

    const field = (label: string, key: keyof typeof f, hint?: string, type = 'text') => (
        <label className="tm-field">
            <span className="form-label">{label}</span>
            <input className="tm-input" type={type} step="any" value={String(f[key])} onChange={(e) => setF({ ...f, [key]: e.target.value })} />
            {hint && <span className="tm-hint">{hint}</span>}
        </label>
    );

    return (
        <div className="card p-4" data-testid={`profile-${profile.name}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <h3 className="text-[15px] font-semibold text-foreground">{profile.name}</h3>
                    <p className="text-[12.5px] text-faint">{TIMEFRAME_LABELS[profile.timeframe]} · vs {profile.benchmark} · risk {p100(profile.risk.riskPerTradePct)}% per trade · min {profile.risk.minRewardRisk}R · max position {p100(profile.constraints.maxPositionPct)}%</p>
                    <p className="mt-1 max-w-2xl text-[13px] text-muted-foreground">{profile.description}</p>
                    {(profile.fundamentalCriteria.length > 0 || profile.qualitativeCriteria.length > 0) && (
                        <p className="mt-1 text-[12px] text-faint">{profile.fundamentalCriteria.length + profile.qualitativeCriteria.length} fundamental/qualitative criteria stored, <span className="text-warn">unverified</span>: kept for later research, never assumed to be met.</p>
                    )}
                </div>
                <div className="flex gap-2">
                    <button type="button" className="btn btn-ghost" onClick={() => setOpen(!open)}>{open ? 'Close' : 'Edit'}</button>
                    <button type="button" className="btn btn-ghost text-down" onClick={() => void remove()}>Delete</button>
                </div>
            </div>
            {open && (
                <div className="mt-4 grid gap-4">
                    <div className="grid gap-3 sm:grid-cols-4">
                        {field('Name', 'name')}
                        <label className="tm-field">
                            <span className="form-label">Timeframe</span>
                            <select className="tm-input" value={f.timeframe} onChange={(e) => setF({ ...f, timeframe: e.target.value as typeof f.timeframe })}>{TIMEFRAMES.map((t) => <option key={t} value={t}>{TIMEFRAME_LABELS[t]}</option>)}</select>
                        </label>
                        {field('Benchmark', 'benchmark', 'Yahoo symbol, e.g. SPY')}
                        {field('Max 60-day volatility (%)', 'maxVol', 'Blank = no limit')}
                    </div>
                    <label className="tm-field"><span className="form-label">Description</span><textarea className="tm-input min-h-16" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
                    <fieldset>
                        <legend className="form-label">Allowed trends (none ticked = any)</legend>
                        <div className="flex flex-wrap gap-3 text-[13px]">
                            {TRENDS.map((t) => (
                                <label key={t} className="flex items-center gap-1.5">
                                    <input type="checkbox" checked={f.allowedTrends.includes(t)} onChange={(e) => setF({ ...f, allowedTrends: e.target.checked ? [...f.allowedTrends, t] : f.allowedTrends.filter((x) => x !== t) })} />
                                    {TREND_LABELS[t]}
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                        {field('Risk per trade (%)', 'riskPerTradePct')}
                        {field('Min reward-to-risk', 'minRewardRisk')}
                        {field('Max position (%)', 'maxPositionPct')}
                        {field('Max sector (%)', 'maxSectorPct')}
                        {field('Max portfolio risk (%)', 'maxPortfolioRiskPct')}
                        <label className="flex items-center gap-2 pt-6 text-[13px]"><input type="checkbox" checked={f.requireStop} onChange={(e) => setF({ ...f, requireStop: e.target.checked })} /> Stop required</label>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                            <span className="form-label">Screener weights (blank = default; 0 = off)</span>
                            <div className="grid grid-cols-2 gap-2">
                                {SCREEN_IDS.map((sid) => (
                                    <label key={sid} className="flex items-center justify-between gap-2 text-[12.5px]">
                                        <span className="truncate text-muted-foreground">{SCREEN_LABELS[sid]}</span>
                                        <input className="tm-input w-20" inputMode="decimal" placeholder={String(DEFAULT_SCREENING.weights[sid])} value={f.weights[sid] ?? ''} onChange={(e) => setF({ ...f, weights: { ...f.weights, [sid]: e.target.value } })} />
                                    </label>
                                ))}
                            </div>
                        </div>
                        <div>
                            <span className="form-label">Thresholds (blank = default)</span>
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
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="tm-field"><span className="form-label">Fundamental criteria (one per line, unverified)</span><textarea className="tm-input min-h-24" value={f.fundamental} onChange={(e) => setF({ ...f, fundamental: e.target.value })} /></label>
                        <label className="tm-field"><span className="form-label">Qualitative criteria (one per line, unverified)</span><textarea className="tm-input min-h-24" value={f.qualitative} onChange={(e) => setF({ ...f, qualitative: e.target.value })} /></label>
                    </div>
                    <div><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save profile'}</button></div>
                </div>
            )}
        </div>
    );
}
