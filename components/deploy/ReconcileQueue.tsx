'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { assignToMandate } from '@/lib/actions/deploy.actions';
import type { ReconcileItem } from '@/lib/deploy/mandate.server';
import { LocalTime } from '@/components/terminal/DataStatus';

// Holdings, working buy orders and fills (last 90 days) that belong to no mandate. Only mandates funded by the
// item's own account are offered, so paper and live never mix.
export default function ReconcileQueue({ items, mandates }: { items: ReconcileItem[]; mandates: { id: string; name: string; accountIds: string[]; status: string }[] }) {
    const router = useRouter();
    const [busy, setBusy] = useState<string | null>(null);
    if (!items.length) return <p className="p-4 text-[13px] text-faint">Everything is assigned.</p>;
    const assign = async (it: ReconcileItem, mandateId: string) => {
        if (!mandateId) return;
        setBusy(it.ref);
        const r = await assignToMandate(mandateId, it.kind, it.ref);
        setBusy(null);
        if (!r.ok) return void toast.error(r.error);
        toast.success('Assigned');
        router.refresh();
    };
    return (
        <div className="overflow-x-auto">
            <table className="data-table" data-testid="reconcile-queue">
                <thead><tr><th>Kind</th><th>Item</th><th>Account</th><th>When</th><th>Assign to</th></tr></thead>
                <tbody>
                    {items.map((it) => {
                        const options = mandates.filter((m) => m.status !== 'closed' && m.accountIds.includes(it.accountId));
                        return (
                            <tr key={`${it.kind}:${it.ref}`}>
                                <td><span className="pill h-6 px-2 text-[11px]">{it.kind === 'execution' ? 'fill' : it.kind === 'position' ? 'holding' : 'order'}</span></td>
                                <td className="text-[13px]">{it.label}</td>
                                <td className="text-[12px] text-faint">{it.environment}</td>
                                <td className="text-[12px] text-faint"><LocalTime iso={it.time} /></td>
                                <td>
                                    {options.length ? (
                                        <select className="tm-input max-w-[220px]" aria-label={`Assign ${it.label}`} disabled={busy === it.ref} defaultValue="" onChange={(e) => void assign(it, e.target.value)}>
                                            <option value="">Choose mandate…</option>
                                            {options.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                                        </select>
                                    ) : <span className="text-[12px] text-faint">No mandate funded by this account</span>}
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
