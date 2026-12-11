'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { deleteMandate, setMandateStatus, unassignFromMandate } from '@/lib/actions/deploy.actions';
import type { MandateRow } from '@/lib/deploy/mandate.server';
import { money, percent } from '@/lib/terminal/format';
import { cn } from '@/lib/utils';
import MandateForm from '@/components/deploy/MandateForm';

type Opt = { id: string; name: string };

export default function MandateCard({ m, accounts, watchlists, profiles }: { m: MandateRow; accounts: (Opt & { environment: string })[]; watchlists: Opt[]; profiles: Opt[] }) {
    const router = useRouter();
    const [editing, setEditing] = useState(false);
    const r = m.result;
    const ccy = m.config.baseCurrency;
    const act = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
        const res = await fn();
        if (!res.ok) return void toast.error(res.error ?? 'Failed');
        router.refresh();
    };
    const tile = (label: string, value: string, note?: string, tone?: string) => (
        <div className="min-w-0"><span className="kicker">{label}</span><span className={cn('num block truncate text-[17px] font-semibold text-foreground', tone)}>{value}</span>{note && <span className="block text-[11.5px] text-faint">{note}</span>}</div>
    );
    const deployed = Math.max(0, Math.min(1, r.progress));
    const committed = Math.max(0, Math.min(1 - deployed, r.committedPct));
    return (
        <div className="card p-4" data-testid={`mandate-${m.name}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h3 className="text-[16px] font-semibold text-foreground">{m.name} <span className={cn('pill ml-1 h-6 px-2 text-[11px]', m.environment === 'paper' ? 'text-warn' : '')}>{m.environment === 'paper' ? 'PAPER' : m.environment}</span> {m.status !== 'active' && <span className="pill h-6 px-2 text-[11px]">{m.status}</span>}</h3>
                    {m.description && <p className="max-w-2xl text-[13px] text-muted-foreground">{m.description}</p>}
                    <p className="text-[12px] text-faint">
                        Budget {money(m.config.budget, ccy)} · from {m.config.startDate}{r.horizon.endDate ? ` to ${r.horizon.endDate} (${r.horizon.daysLeft} days left)` : ''} · reserve {money(m.config.minCashReserve, ccy)}
                        {r.riskBudgetBase !== null ? ` · risk per trade ${money(r.riskBudgetBase, ccy)}` : ` · risk per trade unknown: ${r.riskBudgetReason}`}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn btn-ghost" onClick={() => setEditing(!editing)}>{editing ? 'Close' : 'Edit'}</button>
                    {m.status === 'active'
                        ? <button type="button" className="btn btn-ghost" onClick={() => void act(() => setMandateStatus(m.id, 'paused'))}>Pause</button>
                        : <button type="button" className="btn btn-ghost" onClick={() => void act(() => setMandateStatus(m.id, 'active'))}>Activate</button>}
                    {m.status !== 'closed' && <button type="button" className="btn btn-ghost" onClick={() => void act(() => setMandateStatus(m.id, 'closed'))}>Close</button>}
                    <button type="button" className="btn btn-ghost text-down" onClick={() => { if (confirm(`Delete mandate "${m.name}" and its assignments? Positions, orders and fills are not touched.`)) void act(() => deleteMandate(m.id)); }}>Delete</button>
                </div>
            </div>

            <div className="mt-3 h-2 overflow-hidden rounded-full bg-hover" title={`${percent(r.progress)} deployed, ${percent(r.committedPct)} committed`}>
                <div className="flex h-full">
                    <div className="h-full bg-brand" style={{ width: `${deployed * 100}%` }} />
                    <div className="h-full bg-brand/40" style={{ width: `${committed * 100}%` }} />
                </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
                {tile('Purchased', money(r.purchasesBase, ccy, { compact: true }), r.openingsBase ? `${money(r.openingsBase, ccy, { compact: true })} as assigned holdings` : undefined)}
                {tile('Committed', money(r.committedBase, ccy, { compact: true }), r.conditionalBase ? `+${money(r.conditionalBase, ccy, { compact: true })} conditional` : 'working buy orders')}
                {tile('Returned', money(r.returnedBase, ccy, { compact: true }), m.config.recycle === 'none' ? 'not recycled' : `by ${m.config.recycle}`)}
                {tile('Remaining', money(r.remainingBase, ccy, { compact: true }), 'budget left after reserve', r.remainingBase < 0 ? 'text-down' : undefined)}
                {tile('Fundable now', money(m.fundableNowBase, ccy, { compact: true }), m.cashShortfallBase > 0 ? `${money(m.cashShortfallBase, ccy, { compact: true })} short of cash` : 'from real cash', m.cashShortfallBase > 0 ? 'text-warn' : undefined)}
                {tile('Exposure', money(r.exposureBase, ccy, { compact: true }), r.unrealizedBase !== null ? `${money(r.unrealizedBase, ccy, { signed: true, compact: true })} unrealized` : undefined)}
                {tile('Risk to stops', money(r.riskBase, ccy, { compact: true }), r.riskUnknown.length ? `unknown for ${r.riskUnknown.join(', ')}` : 'estimate')}
                {tile('Pace left', r.pace ? money(r.pace.remainingPaceBase, ccy, { compact: true }) : '—', r.pace ? `of ${money(r.pace.allowedToDateBase, ccy, { compact: true })} allowed to date` : 'no pacing')}
            </div>
            {r.realizedBase !== 0 && <p className="mt-2 text-[12px] text-faint">Realized on assigned sales: {money(r.realizedBase, ccy, { signed: true })}</p>}
            {!!r.violations.length && <ul className="mt-3 list-disc pl-5 text-[12.5px] text-warn">{r.violations.map((v) => <li key={v}>{v}</li>)}</ul>}
            {!!r.gaps.length && <p className="mt-2 text-[12px] text-faint">Not counted: {r.gaps.join('; ')}</p>}
            {m.fxNote && <p className="mt-1 text-[12px] text-faint">{m.fxNote}.</p>}
            {!!r.excludedBeforeOpening.length && <p className="mt-1 text-[12px] text-faint">{r.excludedBeforeOpening.length} earlier fill(s) are inside an assigned holding&apos;s cost and are not counted again.</p>}

            <details className="mt-3">
                <summary className="cursor-pointer text-[13px] text-muted-foreground">Assigned ({m.assignments.length})</summary>
                {m.assignments.length ? (
                    <ul className="mt-2 divide-y divide-border text-[13px]">
                        {m.assignments.map((a) => (
                            <li key={a.id} className="flex items-center gap-3 py-1.5">
                                <span className="pill h-6 px-2 text-[11px]">{a.kind}</span>
                                <span className="min-w-0 flex-1 truncate">{a.label}</span>
                                <button type="button" className="btn btn-ghost h-7" onClick={() => void act(() => unassignFromMandate(a.id))}>Unassign</button>
                            </li>
                        ))}
                    </ul>
                ) : <p className="mt-2 text-[12.5px] text-faint">Nothing assigned yet. Use the reconciliation list below. Doing nothing is a valid outcome: unused capital simply remains.</p>}
            </details>
            {editing && <div className="mt-3 border-t border-border"><MandateForm existing={m} accounts={accounts} watchlists={watchlists} profiles={profiles} baseCurrency={ccy} onDone={() => setEditing(false)} /></div>}
        </div>
    );
}
