'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { saveCash } from '@/lib/actions/terminal.actions';
import { COMMON_CURRENCIES } from '@/lib/terminal/types';

// Cash balances by currency for the manual account: this is the "available investment capital".
export default function CashEditor({ initial }: { initial: { currency: string; amount: number }[] }) {
    const router = useRouter();
    const [rows, setRows] = useState(() => initial.map((c) => ({ currency: c.currency, amount: String(c.amount) })));
    const [saving, setSaving] = useState(false);
    const update = (i: number, patch: Partial<{ currency: string; amount: string }>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        const res = await saveCash(rows.filter((r) => r.currency || r.amount));
        setSaving(false);
        if (!res.ok) return void toast.error(res.error);
        toast.success('Cash saved');
        router.refresh();
    };

    return (
        <form onSubmit={save} className="flex flex-col gap-3 p-4">
            {rows.length === 0 && <p className="text-[13px] text-faint">No cash recorded. Add a balance per currency.</p>}
            {rows.map((row, i) => (
                <div key={i} className="flex items-center gap-2">
                    <input className="tm-input mono !w-24 shrink-0 uppercase" list="tm-currencies-cash" maxLength={3} required placeholder="USD" value={row.currency} onChange={(e) => update(i, { currency: e.target.value })} aria-label="Currency" />
                    <input className="tm-input num min-w-0 flex-1" type="number" step="any" required placeholder="0.00" value={row.amount} onChange={(e) => update(i, { amount: e.target.value })} aria-label="Amount" />
                    <button type="button" className="icon-btn is-danger" onClick={() => setRows((r) => r.filter((_, j) => j !== i))} aria-label="Remove balance"><Trash2 /></button>
                </div>
            ))}
            <datalist id="tm-currencies-cash">{COMMON_CURRENCIES.map((c) => <option key={c} value={c} />)}</datalist>
            <div className="flex items-center justify-between gap-2">
                <button type="button" className="btn btn-ghost" onClick={() => setRows((r) => [...r, { currency: '', amount: '' }])}><Plus /> Add currency</button>
                <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save cash'}</button>
            </div>
        </form>
    );
}
