'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import InstrumentFields from '@/components/terminal/InstrumentFields';
import { LocalTime } from '@/components/terminal/DataStatus';
import { deletePlan, savePlan, type InstrumentInput, type PlanInput } from '@/lib/actions/terminal.actions';
import { distanceToEntry, plannedEntry, rewardToRisk } from '@/lib/terminal/calc';
import { percent } from '@/lib/terminal/format';
import { PLAN_STATUSES, PLAN_STATUS_LABELS, TIMEFRAMES, TIMEFRAME_LABELS } from '@/lib/terminal/types';
import type { WatchlistPlan } from '@/lib/terminal/watchlist-columns';

const n = (s: string | number | undefined) => (s === undefined || s === '' ? null : Number(s));
const str = (v: number | null) => (v === null ? '' : String(v));

export default function PlanForm({ plan, instrument, currentPrice }: { plan: WatchlistPlan | null; instrument: InstrumentInput; currentPrice: number | null }) {
    const router = useRouter();
    const [form, setForm] = useState<PlanInput>({
        instrument,
        status: plan?.status ?? 'watching',
        entryLow: plan ? str(plan.entryLow) : '',
        entryHigh: plan ? str(plan.entryHigh) : '',
        stopLoss: plan ? str(plan.stopLoss) : '',
        target: plan ? str(plan.target) : '',
        timeframe: plan?.timeframe ?? '',
        thesis: plan?.thesis ?? '',
    });
    const [saving, setSaving] = useState(false);
    const [editIdentity, setEditIdentity] = useState(!plan && (!instrument.exchange || !instrument.currency));
    const set = (patch: Partial<PlanInput>) => setForm((f) => ({ ...f, ...patch }));

    const entry = plannedEntry(n(form.entryLow), n(form.entryHigh));
    const rr = rewardToRisk(entry, n(form.stopLoss), n(form.target));
    const dist = distanceToEntry(currentPrice, n(form.entryLow), n(form.entryHigh));

    const submit = async (markAnalyzed: boolean) => {
        setSaving(true);
        const res = await savePlan({ ...form, markAnalyzed });
        setSaving(false);
        if (!res.ok) return void toast.error(res.error);
        toast.success(markAnalyzed ? 'Plan saved and marked analysed' : 'Plan saved');
        router.refresh();
    };

    const remove = async () => {
        if (!plan || !confirm('Delete this investment plan?')) return;
        const res = await deletePlan(plan.id);
        if (!res.ok) return void toast.error(res.error);
        toast.success('Plan deleted');
        router.refresh();
    };

    const i = form.instrument;
    return (
        <form onSubmit={(e) => { e.preventDefault(); void submit(false); }} className="flex flex-col gap-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="tm-planned">Planned levels · not broker orders</span>
                {plan && <span className="text-[12px] text-faint">Last analysis: <LocalTime iso={plan.lastAnalysisAt} fallback="never" /></span>}
            </div>

            {editIdentity ? (
                <InstrumentFields value={i} onChange={(instrument) => set({ instrument })} />
            ) : (
                <div className="flex items-center justify-between gap-2 rounded-[10px] bg-page px-3 py-2 text-[13px]">
                    <span><span className="mono font-semibold text-foreground">{i.symbol}</span> <span className="text-faint">· {i.exchange} · {i.currency} · {i.assetType}</span></span>
                    <button type="button" className="text-[12px] text-brand-ink" onClick={() => setEditIdentity(true)}>Change</button>
                </div>
            )}

            <div className="grid grid-cols-2 gap-3">
                <label className="tm-field">
                    <span className="form-label">Entry low</span>
                    <input className="tm-input num" type="number" step="any" min="0" value={String(form.entryLow ?? '')} onChange={(e) => set({ entryLow: e.target.value })} />
                </label>
                <label className="tm-field">
                    <span className="form-label">Entry high</span>
                    <input className="tm-input num" type="number" step="any" min="0" value={String(form.entryHigh ?? '')} onChange={(e) => set({ entryHigh: e.target.value })} />
                </label>
                <label className="tm-field">
                    <span className="form-label">Stop loss</span>
                    <input className="tm-input num" type="number" step="any" min="0" value={String(form.stopLoss ?? '')} onChange={(e) => set({ stopLoss: e.target.value })} />
                </label>
                <label className="tm-field">
                    <span className="form-label">Target</span>
                    <input className="tm-input num" type="number" step="any" min="0" value={String(form.target ?? '')} onChange={(e) => set({ target: e.target.value })} />
                </label>
                <label className="tm-field">
                    <span className="form-label">Status</span>
                    <select className="tm-input" value={form.status} onChange={(e) => set({ status: e.target.value })}>
                        {PLAN_STATUSES.map((s) => <option key={s} value={s}>{PLAN_STATUS_LABELS[s]}</option>)}
                    </select>
                </label>
                <label className="tm-field">
                    <span className="form-label">Timeframe</span>
                    <select className="tm-input" value={form.timeframe ?? ''} onChange={(e) => set({ timeframe: e.target.value })}>
                        <option value="">—</option>
                        {TIMEFRAMES.map((t) => <option key={t} value={t}>{TIMEFRAME_LABELS[t]}</option>)}
                    </select>
                </label>
            </div>

            <dl className="grid grid-cols-2 gap-2 rounded-[10px] bg-page px-3 py-2.5 text-[12.5px]">
                <div><dt className="text-faint">Reward : risk</dt><dd className="num font-semibold text-foreground">{rr === null ? '—' : `${rr.toFixed(2)}R`}</dd></div>
                <div><dt className="text-faint">To entry</dt><dd className="num font-semibold text-foreground">{currentPrice === null ? 'No price' : dist === 0 ? 'In range' : percent(dist === null ? null : -dist, { signed: true })}</dd></div>
            </dl>

            <label className="tm-field">
                <span className="form-label">Thesis</span>
                <textarea className="tm-input" rows={4} maxLength={5000} placeholder="Why this, why now, what would prove it wrong" value={form.thesis ?? ''} onChange={(e) => set({ thesis: e.target.value })} />
            </label>

            <div className="flex flex-wrap items-center gap-2">
                <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : plan ? 'Save plan' : 'Create plan'}</button>
                <button type="button" className="btn btn-ghost" disabled={saving} onClick={() => void submit(true)}>Save &amp; mark analysed</button>
                {plan && <button type="button" className="btn btn-ghost ms-auto text-down" onClick={remove}>Delete</button>}
            </div>
        </form>
    );
}
