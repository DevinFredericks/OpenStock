'use client';

import { useMemo, useState } from 'react';
import { sizePosition, SIZEABLE_TYPES } from '@/lib/deploy/sizing';
import { money, percent, quantity as fmtQty } from '@/lib/terminal/format';
import { ASSET_TYPES, ASSET_TYPE_LABELS } from '@/lib/terminal/types';
import { cn } from '@/lib/utils';

export type SizingMandate = { id: string; name: string; currency: string; riskBudget: number | null; riskBudgetReason: string | null; maxPosition: number | null; available: number; exposureBySymbol: Record<string, number>; minRewardRisk: number | null };
export type SizingPlan = { id: string; symbol: string; assetType: string; currency: string; multiplier: number; entry: number | null; stop: number | null; target: number | null };

const n = (v: string) => (v.trim() === '' ? null : Number(v));

// Illustrative sizing only. Computed in the browser with the same tested function the server uses; no order is
// created and nothing is sent to the broker.
export default function SizingCalculator({ mandates, plans, fx }: { mandates: SizingMandate[]; plans: SizingPlan[]; fx: Record<string, Record<string, number | null>> }) {
    const [f, setF] = useState({
        mandateId: mandates[0]?.id ?? '', planId: '', symbol: '', assetType: 'stock', direction: 'long', currency: mandates[0]?.currency ?? 'USD',
        entry: '', stop: '', target: '', multiplier: '1', increment: '1', riskOverride: '', feePerUnit: '0', feePct: '0', minFee: '0', slippagePct: '0.05', fxOverride: '',
    });
    const m = mandates.find((x) => x.id === f.mandateId) ?? null;
    const pickPlan = (id: string) => {
        const p = plans.find((x) => x.id === id);
        if (!p) return setF({ ...f, planId: '' });
        setF({ ...f, planId: id, symbol: p.symbol, assetType: p.assetType, currency: p.currency, multiplier: String(p.multiplier), increment: p.assetType === 'crypto' ? '0.0001' : '1',
            entry: p.entry === null ? '' : String(p.entry), stop: p.stop === null ? '' : String(p.stop), target: p.target === null ? '' : String(p.target), direction: p.stop !== null && p.entry !== null && p.stop > p.entry ? 'short' : 'long' });
    };
    const fxRate = n(f.fxOverride) ?? (m ? (f.currency.toUpperCase() === m.currency ? 1 : fx[m.currency]?.[f.currency.toUpperCase()] ?? null) : 1);
    const riskBudget = n(f.riskOverride) ?? m?.riskBudget ?? null;

    const res = useMemo(() => {
        const entry = n(f.entry), stop = n(f.stop);
        if (entry === null || stop === null || riskBudget === null) return null;
        return sizePosition({
            assetType: f.assetType, direction: f.direction as 'long' | 'short', entry, stop, target: n(f.target), multiplier: n(f.multiplier) ?? 1, increment: n(f.increment) ?? 1,
            fxToBase: fxRate, riskBudgetBase: riskBudget, maxPositionBase: m?.maxPosition ?? null, existingExposureBase: m?.exposureBySymbol[f.symbol.toUpperCase()] ?? 0,
            availableCapitalBase: m ? m.available : null, feePerUnit: n(f.feePerUnit) ?? 0, feePct: (n(f.feePct) ?? 0) / 100, minFee: n(f.minFee) ?? 0, slippagePct: (n(f.slippagePct) ?? 0) / 100,
            minRewardRisk: m?.minRewardRisk ?? null,
        });
    }, [f, fxRate, riskBudget, m]);
    const base = m?.currency ?? f.currency;
    const field = (label: string, key: keyof typeof f, hint?: string) => (
        <label className="tm-field"><span className="form-label">{label}</span><input className="tm-input num" inputMode="decimal" value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} aria-label={label} />{hint && <span className="tm-hint">{hint}</span>}</label>
    );

    return (
        <div className="grid gap-4 p-4 lg:grid-cols-[1.3fr_1fr]" data-testid="sizing-calculator">
            <div className="grid gap-3">
                <div className="grid gap-3 sm:grid-cols-3">
                    <label className="tm-field">
                        <span className="form-label">Mandate</span>
                        <select className="tm-input" value={f.mandateId} onChange={(e) => setF({ ...f, mandateId: e.target.value })} aria-label="Mandate">
                            <option value="">None (risk budget below)</option>
                            {mandates.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                    </label>
                    <label className="tm-field">
                        <span className="form-label">From plan</span>
                        <select className="tm-input" value={f.planId} onChange={(e) => pickPlan(e.target.value)} aria-label="From plan">
                            <option value="">Manual input</option>
                            {plans.map((p) => <option key={p.id} value={p.id}>{p.symbol}</option>)}
                        </select>
                    </label>
                    <label className="tm-field"><span className="form-label">Symbol</span><input className="tm-input mono uppercase" value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value })} /><span className="tm-hint">For existing mandate exposure</span></label>
                </div>
                <div className="grid gap-3 sm:grid-cols-4">
                    <label className="tm-field">
                        <span className="form-label">Type</span>
                        <select className="tm-input" value={f.assetType} onChange={(e) => setF({ ...f, assetType: e.target.value })}>{ASSET_TYPES.map((t) => <option key={t} value={t}>{ASSET_TYPE_LABELS[t]}{(SIZEABLE_TYPES as readonly string[]).includes(t) ? '' : ' (unsupported)'}</option>)}</select>
                    </label>
                    <label className="tm-field">
                        <span className="form-label">Direction</span>
                        <select className="tm-input" value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="long">Long</option><option value="short">Short</option></select>
                    </label>
                    <label className="tm-field"><span className="form-label">Currency</span><input className="tm-input mono uppercase" maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} /></label>
                    {field(`FX to ${base}`, 'fxOverride', fxRate === null ? 'No rate: enter one' : `Using ${fxRate}`)}
                    {field('Entry', 'entry')}
                    {field('Stop', 'stop')}
                    {field('Target', 'target', 'Optional')}
                    {field('Multiplier', 'multiplier')}
                    {field('Quantity step', 'increment')}
                    {field(`Risk budget (${base})`, 'riskOverride', m ? (m.riskBudget !== null ? `Mandate: ${money(m.riskBudget, base)}` : m.riskBudgetReason ?? '') : 'Required without a mandate')}
                    {field('Fee per unit', 'feePerUnit')}
                    {field('Fee (% of value)', 'feePct')}
                    {field('Minimum fee per order', 'minFee')}
                    {field('Slippage per fill (%)', 'slippagePct')}
                </div>
            </div>
            <div className="card p-4" aria-live="polite">
                <h3 className="kicker">Illustrative size</h3>
                {!res ? <p className="mt-2 text-[13px] text-faint">Enter an entry, a stop and a risk budget.</p> : !res.supported ? <p className="mt-2 text-[13px] text-warn" data-testid="sizing-unsupported">{res.reason}</p> : (
                    <div className="mt-2 grid gap-2 text-[13px]">
                        <p className="num text-[26px] font-bold text-foreground" data-testid="sizing-quantity">{fmtQty(res.quantity)} <span className="text-[13px] font-normal text-faint">units{res.binding ? ` · limited by ${res.binding}` : ''}</span></p>
                        <Row k="Max by risk" v={fmtQty(res.byRisk)} />
                        <Row k="Max by allocation" v={res.byAllocation === null ? 'no limit' : fmtQty(res.byAllocation)} />
                        <Row k="Max by deployable capital" v={res.byCapital === null ? 'no limit' : fmtQty(res.byCapital)} />
                        <Row k={f.direction === 'short' ? 'Notional' : 'Capital required'} v={money(res.capitalRequiredBase, base)} />
                        <Row k="Estimated risk at stop" v={money(res.riskAtStopBase, base)} tone="text-down" />
                        <Row k="Reward at target (net)" v={money(res.rewardBase, base)} tone="text-up" />
                        <Row k="Reward-to-risk (gross / net)" v={`${res.rewardRisk === null ? '—' : res.rewardRisk.toFixed(2)} / ${res.rewardRiskNet === null ? '—' : res.rewardRiskNet.toFixed(2)}`} />
                        {m && <Row k="Mandate deployable now" v={money(m.available, base)} />}
                        {m?.maxPosition != null && <Row k="Position limit (incl. held)" v={`${money(m.maxPosition, base)} (${money(m.exposureBySymbol[f.symbol.toUpperCase()] ?? 0, base)} held)`} />}
                        {!!res.violations.length && <ul className="list-disc pl-4 text-warn" data-testid="sizing-violations">{res.violations.map((v) => <li key={v}>{v}</li>)}</ul>}
                        <ul className="list-disc pl-4 text-[12px] text-faint">{res.notes.map((x) => <li key={x}>{x}</li>)}</ul>
                        <p className="text-[12px] text-faint">Risk per unit {money(res.perUnitRiskBase, base)} incl. slippage {percent((n(f.slippagePct) ?? 0) / 100, { digits: 2 })} per fill. Nothing here places an order.</p>
                    </div>
                )}
            </div>
        </div>
    );
}

const Row = ({ k, v, tone }: { k: string; v: string; tone?: string }) => <div className="flex justify-between gap-3"><span className="text-faint">{k}</span><span className={cn('num text-foreground', tone)}>{v}</span></div>;
