import Link from 'next/link';
import DataStatusLabel from '@/components/terminal/DataStatus';
import { LocalTime } from '@/components/terminal/DataStatus';
import { percent, price } from '@/lib/terminal/format';
import { PLAN_STATUS_LABELS, type PlanStatus } from '@/lib/terminal/types';
import type { OpportunityRow } from '@/lib/terminal/portfolio.server';
import { cn } from '@/lib/utils';

// Plans waiting for an entry, nearest to their entry first. All levels are planned, none are orders.
export default function OpportunitiesTable({ rows, compact = false }: { rows: OpportunityRow[]; compact?: boolean }) {
    return (
        <div className="overflow-x-auto rounded-[14px]">
            <table className="data-table">
                <thead>
                    <tr>
                        <th>Instrument</th>
                        <th className="is-num">Price</th>
                        <th className="is-num"><span className="tm-planned">Planned</span> entry</th>
                        <th className="is-num">To entry</th>
                        {!compact && <th className="is-num">Stop / target</th>}
                        <th className="is-num">R:R</th>
                        <th>Status</th>
                        {!compact && <th>Last analysis</th>}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r) => {
                        const cur = r.instrument.currency;
                        const href = r.instrument.dataSymbol ? `/stocks/${r.instrument.dataSymbol}` : null;
                        const name = <><span className="mono font-semibold text-foreground">{r.instrument.symbol}</span> <span className="text-[11px] text-faint">{r.instrument.exchange} · {cur}</span></>;
                        return (
                            <tr key={r.id}>
                                <td>{href ? <Link href={href} className="hover:text-brand-ink">{name}</Link> : name}</td>
                                <td className="is-num">
                                    <span className="font-semibold text-foreground">{price(r.price.price)}</span>
                                    <span className="block"><DataStatusLabel status={r.price.status} asOf={r.price.asOf} source={r.price.source} /></span>
                                </td>
                                <td className="is-num">{r.entryLow !== null && r.entryHigh !== null && r.entryLow !== r.entryHigh ? `${price(r.entryLow)}–${price(r.entryHigh)}` : price(r.entryLow ?? r.entryHigh)}</td>
                                <td className={cn('is-num font-semibold', r.inRange ? 'text-up' : 'text-muted-foreground')}>
                                    {r.distanceToEntry === 0 ? 'In range' : percent(r.distanceToEntry === null ? null : -r.distanceToEntry, { signed: true })}
                                </td>
                                {!compact && <td className="is-num">{price(r.stopLoss)} / {price(r.target)}</td>}
                                <td className="is-num">{r.rewardRisk === null ? '—' : `${r.rewardRisk.toFixed(1)}R`}</td>
                                <td><span className={cn('pill h-6 px-2', r.status === 'ready' && 'is-brand')}>{PLAN_STATUS_LABELS[r.status as PlanStatus] ?? r.status}</span></td>
                                {!compact && <td className="text-[12.5px] text-faint"><LocalTime iso={r.lastAnalysisAt} fallback="Never" /></td>}
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
