'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import PositionDialog from '@/components/terminal/PositionDialog';
import BrokerPlanDialog from '@/components/terminal/BrokerPlanDialog';
import type { Coverage } from '@/lib/ibkr/coverage';
import DataStatusLabel from '@/components/terminal/DataStatus';
import { deletePosition } from '@/lib/actions/terminal.actions';
import { ATTENTION_LABELS } from '@/lib/terminal/calc';
import { ASSET_TYPE_LABELS } from '@/lib/terminal/types';
import { money, percent, price, quantity, toneOf } from '@/lib/terminal/format';
import type { PositionRow } from '@/lib/terminal/portfolio.server';
import { cn } from '@/lib/utils';

function DeleteButton({ row }: { row: PositionRow }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const onClick = async () => {
        if (!confirm(`Delete ${row.instrument.symbol} (${quantity(row.quantity)} @ ${price(row.avgCost, row.instrument.currency)})? This cannot be undone.`)) return;
        setBusy(true);
        const res = await deletePosition(row.id);
        setBusy(false);
        if (!res.ok) return void toast.error(res.error);
        toast.success('Position deleted');
        router.refresh();
    };
    return <button type="button" className="icon-btn is-danger" onClick={onClick} disabled={busy} title="Delete" aria-label={`Delete ${row.instrument.symbol}`}><Trash2 /></button>;
}

const Instrument = ({ row }: { row: PositionRow }) => {
    const i = row.instrument;
    const inner = (
        <span className="min-w-0">
            <span className="flex items-center gap-2">
                <span className="mono font-semibold text-foreground">{i.symbol}</span>
                <span className="pill h-5 px-1.5 text-[10.5px]">{i.exchange}</span>
                <span className="text-[11px] text-faint">{ASSET_TYPE_LABELS[i.assetType]}</span>
                {row.source === 'ibkr' ? <span className="tm-actual" title={`Reported by Interactive Brokers, account ${row.broker?.accountId ?? ''}`}>IBKR</span> : <span className="pill h-5 px-1.5 text-[10.5px]" title="Entered by hand">Manual</span>}
            </span>
            {i.name && <span className="block max-w-56 truncate text-[12px] text-faint" title={i.name}>{i.name}</span>}
        </span>
    );
    return i.dataSymbol ? <Link href={`/stocks/${i.dataSymbol}`} className="hover:text-brand-ink">{inner}</Link> : inner;
};

const COVERAGE_LABEL = { full: 'Fully protected', partial: 'Partly protected', none: 'No broker stop' } as const;

export default function PositionsTable({ rows, base, closed = false, coverage }: { rows: PositionRow[]; base: string; closed?: boolean; coverage?: Record<string, Coverage> }) {
    if (rows.length === 0) return null;
    return (
        <div className="overflow-x-auto rounded-[14px]">
            <table className="data-table">
                <thead>
                    <tr>
                        <th>Instrument</th>
                        <th className="is-num">Qty @ avg cost</th>
                        {closed ? (
                            <>
                                <th className="is-num">Exit</th>
                                <th className="is-num">Realized P&amp;L</th>
                                <th className="is-num">Realized ({base})</th>
                            </>
                        ) : (
                            <>
                                <th className="is-num">Price</th>
                                <th className="is-num">Market value ({base})</th>
                                <th className="is-num">Unrealized P&amp;L</th>
                                <th className="is-num"><span className="tm-planned">Planned</span> stop / target{coverage && <> · <span className="tm-actual">Broker</span> stop</>}</th>
                            </>
                        )}
                        <th><span className="sr-only">Actions</span></th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r) => {
                        const cur = r.instrument.currency;
                        const pnlPct = r.local.unrealizedPnl !== null && r.local.costBasis ? r.local.unrealizedPnl / Math.abs(r.local.costBasis) : null;
                        return (
                            <tr key={r.id}>
                                <td>
                                    <Instrument row={r} />
                                    {r.attention.length > 0 && (
                                        <div className="mt-1 flex flex-wrap gap-1">
                                            {r.attention.map((a) => (
                                                <span key={a} className={cn('pill h-5 px-1.5 text-[10.5px]', a === 'stop_breached' || a === 'near_stop' ? 'is-down' : a === 'target_reached' ? 'is-up' : '')}>{ATTENTION_LABELS[a]}</span>
                                            ))}
                                        </div>
                                    )}
                                </td>
                                <td className="is-num">
                                    <span className="text-foreground">{quantity(r.quantity)}</span>{r.instrument.multiplier !== 1 && <span className="text-[11px] text-faint"> ×{r.instrument.multiplier}</span>}
                                    <span className="block text-[11.5px] text-faint">@ {price(r.avgCost, cur)}</span>
                                </td>
                                {closed ? (
                                    <>
                                        <td className="is-num">{price(r.exitPrice, cur)}</td>
                                        <td className={cn('is-num font-semibold', toneOf(r.local.realizedPnl))}>{money(r.local.realizedPnl, cur, { signed: true })}</td>
                                        <td className={cn('is-num', toneOf(r.base.realizedPnl))}>{r.base.realizedPnl === null ? <span className="text-warn" title="No FX rate">No FX rate</span> : money(r.base.realizedPnl, base, { signed: true })}</td>
                                    </>
                                ) : (
                                    <>
                                        <td className="is-num">
                                            <span className="font-semibold text-foreground">{price(r.price.price, cur)}</span>
                                            <span className="block"><DataStatusLabel status={r.price.status} asOf={r.price.asOf} source={r.price.source} /></span>
                                        </td>
                                        <td className="is-num">
                                            {r.base.marketValue !== null ? money(r.base.marketValue, base) : <span className="text-warn">{r.price.price === null ? 'Unpriced' : 'No FX rate'}</span>}
                                            <span className="block text-[11px] text-faint">
                                                {cur !== base && r.local.marketValue !== null && <>{money(r.local.marketValue, cur)} · </>}
                                                {r.weight !== null && <>{percent(r.weight)} of positions</>}
                                            </span>
                                        </td>
                                        <td className={cn('is-num font-semibold', toneOf(r.local.unrealizedPnl))}>
                                            {money(r.local.unrealizedPnl, cur, { signed: true })}
                                            <span className="block text-[11px]">{percent(pnlPct, { signed: true })}</span>
                                        </td>
                                        <td className="is-num">
                                            {price(r.plannedStop)} / {price(r.plannedTarget)}
                                            {r.local.stopRisk !== null && <span className="block text-[11px] text-faint">Risk {money(r.local.stopRisk, cur)}</span>}
                                            {coverage?.[r.id] && (() => {
                                                const c = coverage[r.id];
                                                return (
                                                    <span className={cn('block text-[11px]', c.status === 'full' ? 'text-up' : 'text-warn')}>
                                                        {c.stops.length ? `Stop ${c.stops.map((x) => price(x.trigger)).join(', ')} · ` : ''}{COVERAGE_LABEL[c.status]}{c.status === 'partial' ? ` (${quantity(c.coveredQty)}/${quantity(c.positionQty)})` : ''}
                                                    </span>
                                                );
                                            })()}
                                        </td>
                                    </>
                                )}
                                <td>
                                    <div className="flex justify-end gap-1">
                                        {r.source === 'manual' ? (
                                            <>
                                                <PositionDialog row={r}><button type="button" className="icon-btn" title="Edit" aria-label={`Edit ${r.instrument.symbol}`}><Pencil /></button></PositionDialog>
                                                <DeleteButton row={r} />
                                            </>
                                        ) : (
                                            <BrokerPlanDialog row={r}><button type="button" className="icon-btn" title="Planned levels and notes" aria-label={`Edit plan for ${r.instrument.symbol}`}><Pencil /></button></BrokerPlanDialog>
                                        )}
                                    </div>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
