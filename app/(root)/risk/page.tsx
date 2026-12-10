import Link from 'next/link';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { loadPortfolio } from '@/lib/terminal/portfolio.server';
import Panel from '@/components/Panel';
import StatTile from '@/components/terminal/StatTile';
import PartialNote from '@/components/terminal/PartialNote';
import DataStatusLabel from '@/components/terminal/DataStatus';
import { distanceToStop, directionOf } from '@/lib/terminal/calc';
import { money, percent, price, toneOf } from '@/lib/terminal/format';
import { cn } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function RiskPage() {
    const userId = await requireUserIdForRead();
    const view = await loadPortfolio(userId);
    const base = view.settings.baseCurrency;
    const s = view.summary;
    const equity = s.totalValueBase;
    const rows = [...view.open].sort((a, b) => (b.base.stopRisk ?? -1) - (a.base.stopRisk ?? -1));

    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Risk Management</h1>
                    <p className="page-sub">What you would lose if every <span className="tm-planned">Planned</span> stop were hit at its level, from today&apos;s price. Stops are your levels, not broker orders; gaps can go through them.</p>
                </div>
            </header>

            <div className="mb-3 flex flex-col gap-3">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <StatTile label="Risk to stops" value={money(s.plannedRiskBase, base)} tone={s.plannedRiskBase > 0 ? 'text-warn' : undefined} note={`${percent(equity > 0 ? s.plannedRiskBase / equity : null)} of portfolio value`} />
                    <StatTile label="Positions without stop" value={String(s.withoutStop.length)} tone={s.withoutStop.length ? 'text-warn' : undefined} note="Their risk is not bounded by a plan" />
                    <StatTile label="Gross exposure" value={percent(view.exposure.grossOfEquity)} note={money(view.exposure.gross, base, { compact: true })} />
                    <StatTile label="Largest position" value={view.byInstrument[0] ? percent(view.byInstrument[0].weight) : '—'} note={view.byInstrument[0]?.key ?? 'No priced positions'} />
                </div>
                <PartialNote view={view} />
            </div>

            <Panel title="Risk by position" sub="Sorted by money at risk. Risk from cost below zero means the stop locks in a gain.">
                {rows.length === 0 ? (
                    <div className="empty-state py-8"><h3>No open positions</h3><Link href="/portfolio" className="btn btn-ghost mt-2">Go to Portfolio</Link></div>
                ) : (
                    <div className="overflow-x-auto rounded-[14px]">
                        <table className="data-table">
                            <thead>
                                <tr>
                                    <th>Instrument</th>
                                    <th className="is-num">Price</th>
                                    <th className="is-num"><span className="tm-planned">Planned</span> stop</th>
                                    <th className="is-num">Distance</th>
                                    <th className="is-num">Risk from price</th>
                                    <th className="is-num">Risk ({base})</th>
                                    <th className="is-num">% of portfolio</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((r) => {
                                    const cur = r.instrument.currency;
                                    const d = distanceToStop(r.price.price, r.plannedStop, directionOf(r.quantity));
                                    return (
                                        <tr key={r.id}>
                                            <td><span className="mono font-semibold text-foreground">{r.instrument.symbol}</span> <span className="text-[11px] text-faint">{r.instrument.exchange} · {directionOf(r.quantity)}</span></td>
                                            <td className="is-num">{price(r.price.price, cur)}<span className="block"><DataStatusLabel status={r.price.status} asOf={r.price.asOf} source={r.price.source} /></span></td>
                                            <td className="is-num">{r.plannedStop === null ? <span className="text-warn">None</span> : price(r.plannedStop, cur)}</td>
                                            <td className={cn('is-num', d !== null && d <= 0 ? 'text-down font-semibold' : '')}>{d !== null && d <= 0 ? 'Breached' : percent(d)}</td>
                                            <td className="is-num">{money(r.local.stopRisk, cur)}</td>
                                            <td className={cn('is-num font-semibold', toneOf(r.base.stopRisk ? -r.base.stopRisk : null))}>{r.plannedStop === null ? '—' : r.base.stopRisk === null ? <span className="text-warn">No FX rate</span> : money(r.base.stopRisk, base)}</td>
                                            <td className="is-num">{percent(r.base.stopRisk !== null && equity > 0 ? r.base.stopRisk / equity : null, { digits: 2 })}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </Panel>
        </>
    );
}
