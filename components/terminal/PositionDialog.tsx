'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import InstrumentFields, { emptyInstrument } from '@/components/terminal/InstrumentFields';
import { savePosition, type PositionInput } from '@/lib/actions/terminal.actions';
import type { PositionRow } from '@/lib/terminal/portfolio.server';

const str = (n: number | null | undefined) => (typeof n === 'number' ? String(n) : '');
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

function fromRow(row?: PositionRow): PositionInput {
    if (!row) return { instrument: { ...emptyInstrument() }, quantity: '', avgCost: '', fees: '', status: 'open', openedAt: new Date().toISOString().slice(0, 10) };
    const i = row.instrument;
    return {
        id: row.id,
        instrument: { assetType: i.assetType, symbol: i.symbol, exchange: i.exchange, currency: i.currency, name: i.name, dataSymbol: i.dataSymbol ?? '', isin: i.isin ?? '', multiplier: String(i.multiplier) },
        quantity: String(row.quantity),
        avgCost: String(row.avgCost),
        fees: str(row.fees),
        openedAt: day(row.openedAt),
        plannedStop: str(row.plannedStop),
        plannedTarget: str(row.plannedTarget),
        manualPrice: str(row.manualPrice),
        status: row.status,
        exitPrice: str(row.exitPrice),
        closedAt: day(row.closedAt),
        notes: row.notes ?? '',
    };
}

export default function PositionDialog({ row, children }: { row?: PositionRow; children: React.ReactNode }) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState<PositionInput>(() => fromRow(row));
    const [saving, setSaving] = useState(false);
    const set = (patch: Partial<PositionInput>) => setForm((f) => ({ ...f, ...patch }));
    const field = (key: keyof PositionInput) => ({ value: String(form[key] ?? ''), onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => set({ [key]: e.target.value }) });
    const currency = (form.instrument.currency || '').toUpperCase();

    const onOpenChange = (next: boolean) => {
        setOpen(next);
        if (next) setForm(fromRow(row));
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        const res = await savePosition({ ...form, instrument: { ...form.instrument, dataSymbol: form.instrument.dataSymbol || form.instrument.symbol } });
        setSaving(false);
        if (!res.ok) return void toast.error(res.error);
        toast.success(row ? 'Position updated' : 'Position added');
        setOpen(false);
        router.refresh();
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogTrigger asChild>{children}</DialogTrigger>
            <DialogContent className="max-h-[90dvh] gap-5 overflow-y-auto sm:max-w-[640px]">
                <div>
                    <p className="kicker text-brand-ink">Manual entry · actual holding</p>
                    <DialogTitle className="mt-1 text-xl font-bold tracking-tight">{row ? `Edit ${row.instrument.symbol}` : 'Add position'}</DialogTitle>
                    <DialogDescription className="mt-1 text-[13px] text-faint">
                        What you actually hold. Planned stop and target are your own levels, not broker orders.
                    </DialogDescription>
                </div>
                <form onSubmit={submit} className="flex flex-col gap-5">
                    <InstrumentFields value={form.instrument} onChange={(instrument) => set({ instrument })} />

                    <fieldset className="grid gap-3 sm:grid-cols-3">
                        <legend className="form-label mb-2">Holding</legend>
                        <label className="tm-field">
                            <span className="form-label">Quantity</span>
                            <input className="tm-input num" type="number" step="any" required {...field('quantity')} />
                            <span className="tm-hint">Negative for a short.</span>
                        </label>
                        <label className="tm-field">
                            <span className="form-label">Avg cost {currency && `(${currency})`}</span>
                            <input className="tm-input num" type="number" step="any" min="0" required {...field('avgCost')} />
                        </label>
                        <label className="tm-field">
                            <span className="form-label">Fees {currency && `(${currency})`}</span>
                            <input className="tm-input num" type="number" step="any" min="0" {...field('fees')} />
                        </label>
                        <label className="tm-field">
                            <span className="form-label">Opened</span>
                            <input className="tm-input" type="date" {...field('openedAt')} />
                        </label>
                        <label className="tm-field">
                            <span className="form-label">Status</span>
                            <select className="tm-input" {...field('status')}>
                                <option value="open">Open</option>
                                <option value="closed">Closed</option>
                            </select>
                        </label>
                        <label className="tm-field">
                            <span className="form-label">Manual price</span>
                            <input className="tm-input num" type="number" step="any" min="0" placeholder="Only if no feed" {...field('manualPrice')} />
                        </label>
                    </fieldset>

                    {form.status === 'closed' && (
                        <fieldset className="grid gap-3 sm:grid-cols-2">
                            <legend className="form-label mb-2">Exit</legend>
                            <label className="tm-field">
                                <span className="form-label">Exit price {currency && `(${currency})`}</span>
                                <input className="tm-input num" type="number" step="any" min="0" required {...field('exitPrice')} />
                            </label>
                            <label className="tm-field">
                                <span className="form-label">Closed</span>
                                <input className="tm-input" type="date" {...field('closedAt')} />
                            </label>
                        </fieldset>
                    )}

                    <fieldset className="grid gap-3 rounded-[12px] border border-dashed border-line p-3 sm:grid-cols-2">
                        <legend className="px-1"><span className="tm-planned">Planned levels · not orders</span></legend>
                        <label className="tm-field">
                            <span className="form-label">Planned stop</span>
                            <input className="tm-input num" type="number" step="any" min="0" {...field('plannedStop')} />
                        </label>
                        <label className="tm-field">
                            <span className="form-label">Planned target</span>
                            <input className="tm-input num" type="number" step="any" min="0" {...field('plannedTarget')} />
                        </label>
                    </fieldset>

                    <label className="tm-field">
                        <span className="form-label">Notes</span>
                        <textarea className="tm-input" rows={3} maxLength={2000} {...field('notes')} />
                    </label>

                    <div className="flex justify-end gap-2">
                        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
                        <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : row ? 'Save changes' : 'Add position'}</button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
