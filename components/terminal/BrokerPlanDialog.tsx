'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { saveBrokerPositionPlan } from '@/lib/actions/ibkr.actions';
import { price, quantity } from '@/lib/terminal/format';
import type { PositionRow } from '@/lib/terminal/portfolio.server';

const str = (n: number | null) => (n === null ? '' : String(n));

// A broker position: what IBKR reports is shown read-only; only your own planned levels and notes are editable.
export default function BrokerPlanDialog({ row, children }: { row: PositionRow; children: React.ReactNode }) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState({ plannedStop: str(row.plannedStop), plannedTarget: str(row.plannedTarget), notes: row.notes ?? '' });
    const [saving, setSaving] = useState(false);
    const cur = row.instrument.currency;

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        const res = await saveBrokerPositionPlan(row.id, form);
        setSaving(false);
        if (!res.ok) return void toast.error(res.error);
        toast.success('Planned levels saved');
        setOpen(false);
        router.refresh();
    };

    return (
        <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) setForm({ plannedStop: str(row.plannedStop), plannedTarget: str(row.plannedTarget), notes: row.notes ?? '' }); }}>
            <DialogTrigger asChild>{children}</DialogTrigger>
            <DialogContent className="max-h-[90dvh] gap-5 overflow-y-auto sm:max-w-[560px]">
                <div>
                    <p className="kicker text-brand-ink">Interactive Brokers · {row.broker?.accountId}</p>
                    <DialogTitle className="mt-1 text-xl font-bold tracking-tight">{row.instrument.symbol}</DialogTitle>
                    <DialogDescription className="mt-1 text-[13px] text-faint">Holding details come from IBKR and can&apos;t be edited here. Your planned levels and notes are yours and are never overwritten by a sync.</DialogDescription>
                </div>
                <dl className="grid grid-cols-3 gap-3 rounded-[12px] bg-hover/50 p-3 text-[13px]">
                    <div><dt className="kicker">Quantity</dt><dd className="num mt-0.5 text-foreground">{quantity(row.quantity)}</dd></div>
                    <div><dt className="kicker">Avg cost</dt><dd className="num mt-0.5 text-foreground">{price(row.avgCost, cur)}</dd></div>
                    <div><dt className="kicker">IBKR mark</dt><dd className="num mt-0.5 text-foreground">{price(row.broker?.marketPrice ?? null, cur)}</dd></div>
                </dl>
                <form onSubmit={submit} className="flex flex-col gap-4">
                    <fieldset className="grid gap-3 rounded-[12px] border border-dashed border-line p-3 sm:grid-cols-2">
                        <legend className="px-1"><span className="tm-planned">Planned levels · not orders</span></legend>
                        <label className="tm-field">
                            <span className="form-label">Planned stop ({cur})</span>
                            <input className="tm-input num" type="number" step="any" min="0" value={form.plannedStop} onChange={(e) => setForm({ ...form, plannedStop: e.target.value })} />
                        </label>
                        <label className="tm-field">
                            <span className="form-label">Planned target ({cur})</span>
                            <input className="tm-input num" type="number" step="any" min="0" value={form.plannedTarget} onChange={(e) => setForm({ ...form, plannedTarget: e.target.value })} />
                        </label>
                    </fieldset>
                    <label className="tm-field">
                        <span className="form-label">Notes</span>
                        <textarea className="tm-input" rows={3} maxLength={2000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
                    </label>
                    <div className="flex justify-end gap-2">
                        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
                        <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
