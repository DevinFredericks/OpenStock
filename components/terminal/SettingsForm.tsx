'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { saveTerminalSettings } from '@/lib/actions/terminal.actions';
import { COMMON_CURRENCIES } from '@/lib/terminal/types';

export default function SettingsForm({ initial }: { initial: { baseCurrency: string; nearStopPercent: number; nearEntryPercent: number } }) {
    const router = useRouter();
    const [form, setForm] = useState({ baseCurrency: initial.baseCurrency, nearStopPercent: String(initial.nearStopPercent), nearEntryPercent: String(initial.nearEntryPercent) });
    const [saving, setSaving] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        const res = await saveTerminalSettings(form);
        setSaving(false);
        if (!res.ok) return void toast.error(res.error);
        toast.success('Settings saved');
        router.refresh();
    };

    return (
        <form onSubmit={submit} className="grid gap-4 p-4 sm:grid-cols-3">
            <label className="tm-field">
                <span className="form-label">Base currency</span>
                <input className="tm-input mono uppercase" list="tm-base-currencies" maxLength={3} required value={form.baseCurrency} onChange={(e) => setForm({ ...form, baseCurrency: e.target.value })} />
                <datalist id="tm-base-currencies">{COMMON_CURRENCIES.map((c) => <option key={c} value={c} />)}</datalist>
                <span className="tm-hint">Totals are converted to this currency.</span>
            </label>
            <label className="tm-field">
                <span className="form-label">Near-stop alert (%)</span>
                <input className="tm-input num" type="number" step="0.1" min="0" max="50" required value={form.nearStopPercent} onChange={(e) => setForm({ ...form, nearStopPercent: e.target.value })} />
                <span className="tm-hint">Flag a position this close to its planned stop.</span>
            </label>
            <label className="tm-field">
                <span className="form-label">Near-entry range (%)</span>
                <input className="tm-input num" type="number" step="0.1" min="0" max="50" required value={form.nearEntryPercent} onChange={(e) => setForm({ ...form, nearEntryPercent: e.target.value })} />
                <span className="tm-hint">An opportunity is &quot;in range&quot; this close to its entry.</span>
            </label>
            <div className="sm:col-span-3">
                <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button>
            </div>
        </form>
    );
}
