'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { saveMandate, type MandateInput } from '@/lib/actions/deploy.actions';
import { ASSET_TYPES, ASSET_TYPE_LABELS, COMMON_CURRENCIES } from '@/lib/terminal/types';
import type { MandateRow } from '@/lib/deploy/mandate.server';

type Opt = { id: string; name: string };
const pctStr = (v: number | null | undefined) => (typeof v === 'number' ? String(+(v * 100).toFixed(4)) : '');
const s = (v: number | null | undefined) => (typeof v === 'number' ? String(v) : '');

export default function MandateForm({ existing, accounts, watchlists, profiles, baseCurrency, onDone }: {
    existing?: MandateRow; accounts: (Opt & { environment: string })[]; watchlists: Opt[]; profiles: Opt[]; baseCurrency: string; onDone?: () => void;
}) {
    const router = useRouter();
    const c = existing?.config;
    const [f, setF] = useState({
        name: existing?.name ?? '', description: existing?.description ?? '', budget: s(c?.budget), baseCurrency: c?.baseCurrency ?? baseCurrency,
        startDate: c?.startDate ?? new Date().toISOString().slice(0, 10), horizonDays: s(c?.horizonDays), minCashReserve: s(c?.minCashReserve ?? 0),
        maxPositionPct: pctStr(c?.maxPositionPct ?? 0.1), maxSectorPct: pctStr(c?.maxSectorPct ?? 0.3), maxAggregateRiskPct: pctStr(c?.maxAggregateRiskPct ?? 0.05),
        riskBasis: c?.riskPerTrade.basis ?? 'budget', riskValue: c ? (c.riskPerTrade.basis === 'fixed' ? String(c.riskPerTrade.value) : pctStr(c.riskPerTrade.value)) : '1',
        minRewardRisk: s(c?.minRewardRisk ?? 3), paceDaily: s(c?.pacing.daily), paceWeekly: s(c?.pacing.weekly), recycle: c?.recycle ?? 'cost',
        accountIds: c?.accountIds ?? [], eligibleWatchlists: existing?.eligibleWatchlists ?? [], eligibleAssetTypes: existing?.eligibleAssetTypes ?? [],
        strategyProfileId: existing?.strategyProfileId ?? '', priority: s(c?.priority ?? 100),
    });
    const [busy, setBusy] = useState(false);
    const toggle = (key: 'accountIds' | 'eligibleWatchlists' | 'eligibleAssetTypes', v: string) => setF({ ...f, [key]: f[key].includes(v) ? f[key].filter((x) => x !== v) : [...f[key], v] });

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const input: MandateInput = { ...f, id: existing?.id, strategyProfileId: f.strategyProfileId || null };
        const r = await saveMandate(input);
        setBusy(false);
        if (!r.ok) return void toast.error(r.error);
        toast.success(existing ? 'Mandate saved' : 'Mandate created');
        onDone?.();
        router.refresh();
    };
    const input = (label: string, key: keyof typeof f, hint?: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
        <label className="tm-field">
            <span className="form-label">{label}</span>
            <input className="tm-input" value={String(f[key])} onChange={(e) => setF({ ...f, [key]: e.target.value })} {...extra} />
            {hint && <span className="tm-hint">{hint}</span>}
        </label>
    );

    return (
        <form onSubmit={submit} className="grid gap-4 p-4" aria-label={existing ? `Edit ${existing.name}` : 'New mandate'}>
            <div className="grid gap-3 sm:grid-cols-4">
                {input('Name', 'name', undefined, { required: true, maxLength: 80 })}
                {input('Budget', 'budget', 'Capital allocated to this mandate', { required: true, inputMode: 'decimal' })}
                <label className="tm-field">
                    <span className="form-label">Currency</span>
                    <input className="tm-input mono uppercase" list="mandate-ccy" maxLength={3} required value={f.baseCurrency} onChange={(e) => setF({ ...f, baseCurrency: e.target.value })} />
                    <datalist id="mandate-ccy">{COMMON_CURRENCIES.map((x) => <option key={x} value={x} />)}</datalist>
                </label>
                {input('Start date', 'startDate', undefined, { type: 'date', required: true })}
            </div>
            <label className="tm-field"><span className="form-label">Description</span><textarea className="tm-input min-h-14" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
            <div className="grid gap-3 sm:grid-cols-4">
                {input('Horizon (days)', 'horizonDays', 'Blank = open-ended', { inputMode: 'numeric' })}
                {input('Minimum cash reserve', 'minCashReserve', 'Never deployed', { inputMode: 'decimal' })}
                {input('Max position (% of budget)', 'maxPositionPct', undefined, { inputMode: 'decimal' })}
                {input('Max sector (% of budget)', 'maxSectorPct', undefined, { inputMode: 'decimal' })}
                {input('Max aggregate risk (% of budget)', 'maxAggregateRiskPct', 'Sum of risk to stops', { inputMode: 'decimal' })}
                <label className="tm-field">
                    <span className="form-label">Risk per trade basis</span>
                    <select className="tm-input" value={f.riskBasis} onChange={(e) => setF({ ...f, riskBasis: e.target.value as typeof f.riskBasis })}>
                        <option value="budget">% of budget</option>
                        <option value="equity">% of mandate equity</option>
                        <option value="remaining">% of remaining capital</option>
                        <option value="fixed">Fixed amount</option>
                    </select>
                </label>
                {input(f.riskBasis === 'fixed' ? `Risk per trade (${f.baseCurrency})` : 'Risk per trade (%)', 'riskValue', undefined, { required: true, inputMode: 'decimal' })}
                {input('Minimum reward-to-risk', 'minRewardRisk', undefined, { inputMode: 'decimal' })}
                {input('Daily pace (optional)', 'paceDaily', 'Max new deployment per day; unused rolls forward', { inputMode: 'decimal' })}
                {input('Weekly pace (optional)', 'paceWeekly', undefined, { inputMode: 'decimal' })}
                <label className="tm-field">
                    <span className="form-label">Sales return</span>
                    <select className="tm-input" value={f.recycle} onChange={(e) => setF({ ...f, recycle: e.target.value as typeof f.recycle })}>
                        <option value="cost">Cost of what was sold</option>
                        <option value="proceeds">Full proceeds (incl. gains/losses)</option>
                        <option value="none">Nothing (one-way budget)</option>
                    </select>
                </label>
                {input('Priority', 'priority', 'Lower is funded first when cash is short', { inputMode: 'numeric' })}
            </div>
            <fieldset>
                <legend className="form-label">Funding accounts (paper and real-money accounts cannot be combined)</legend>
                <div className="flex flex-wrap gap-3 text-[13px]">
                    {accounts.map((a) => <label key={a.id} className="flex items-center gap-1.5"><input type="checkbox" checked={f.accountIds.includes(a.id)} onChange={() => toggle('accountIds', a.id)} />{a.name} <span className="text-faint">({a.environment})</span></label>)}
                </div>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-3">
                <fieldset>
                    <legend className="form-label">Eligible watchlists (none = any)</legend>
                    <div className="flex flex-col gap-1 text-[13px]">{watchlists.map((w) => <label key={w.id} className="flex items-center gap-1.5"><input type="checkbox" checked={f.eligibleWatchlists.includes(w.id)} onChange={() => toggle('eligibleWatchlists', w.id)} />{w.name}</label>)}</div>
                </fieldset>
                <fieldset>
                    <legend className="form-label">Eligible instrument types (none = any)</legend>
                    <div className="grid grid-cols-2 gap-1 text-[13px]">{ASSET_TYPES.map((t) => <label key={t} className="flex items-center gap-1.5"><input type="checkbox" checked={f.eligibleAssetTypes.includes(t)} onChange={() => toggle('eligibleAssetTypes', t)} />{ASSET_TYPE_LABELS[t]}</label>)}</div>
                </fieldset>
                <label className="tm-field">
                    <span className="form-label">Strategy profile</span>
                    <select className="tm-input" value={f.strategyProfileId} onChange={(e) => setF({ ...f, strategyProfileId: e.target.value })}>
                        <option value="">None</option>
                        {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                </label>
            </div>
            <div><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : existing ? 'Save mandate' : 'Create mandate'}</button></div>
        </form>
    );
}
