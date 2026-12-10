import Link from 'next/link';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { loadPortfolio } from '@/lib/terminal/portfolio.server';
import { loadBrokerView } from '@/lib/ibkr/view.server';
import BrokerStatusBar from '@/components/terminal/BrokerStatusBar';
import OrdersTable from '@/components/terminal/OrdersTable';
import AllocationBars from '@/components/terminal/AllocationBars';
import { quantity } from '@/lib/terminal/format';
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
    const broker = await loadBrokerView(userId, view);
    const t = broker.totals;
    const hasBroker = broker.status.linkedAccounts.length > 0;
    const brokerRows = view.open.filter((r) => broker.coverage[r.id]).sort((a, b) => (broker.coverage[b.id].riskToStopBase ?? 0) - (broker.coverage[a.id].riskToStopBase ?? 0));
    const EXCLUDED: Record<string, string> = { conditional: 'conditional', awaiting_entry: 'bracket awaiting entry', no_trigger_price: 'no trigger price', oca_alternative: 'OCA alternative', wrong_side: 'opposite side' };
    const daysTo = (d: string) => Math.round((Date.parse(d) - Date.parse(new Date().toISOString().slice(0, 10))) / 86_400_000);
    const base = view.settings.baseCurrency;
    const s = view.summary;
    const equity = s.totalValueBase;
    const rows = [...view.open].sort((a, b) => (b.base.stopRisk ?? -1) - (a.base.stopRisk ?? -1));

    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Risk Management</h1>
                    <p className="page-sub">Loss to your stops from today&apos;s price: <span className="tm-actual">Broker</span> stops are working IBKR orders, <span className="tm-planned">Planned</span> stops are your own levels. Stop-based risk is an estimate, not a guaranteed maximum loss: prices can gap through a stop, and stop-limit orders may not fill.</p>
                </div>
            </header>

            <div className="mb-3 flex flex-col gap-3">
                <BrokerStatusBar status={broker.status} />
                {hasBroker && (
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <StatTile label="Risk to broker stops" badge={<span className="tm-actual">Broker</span>} value={money(t.remainingRiskBase, base)} tone={t.remainingRiskBase > 0 ? 'text-warn' : undefined} note={`${percent(equity > 0 ? t.remainingRiskBase / equity : null)} of portfolio · estimate`} />
                        <StatTile label="Unprotected exposure" value={money(t.unprotectedValueBase, base)} tone={t.unprotectedValueBase > 0 ? 'text-warn' : undefined} note="Market value with no working broker stop" />
                        <StatTile label="Stop coverage" value={`${t.protection.full} / ${t.protection.full + t.protection.partial + t.protection.none}`} note={<>fully protected{t.protection.partial > 0 && <> · <span className="text-warn">{t.protection.partial} partial</span></>}{t.protection.none > 0 && <> · <span className="text-warn">{t.protection.none} none</span></>}</>} />
                        <StatTile label="If planned stops were placed" badge={<span className="tm-planned">Planned</span>} value={money(t.proposedRiskBase, base)} note="Extra risk to your planned stops on the unprotected part" />
                    </div>
                )}
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <StatTile label="Risk to stops" value={money(s.plannedRiskBase, base)} tone={s.plannedRiskBase > 0 ? 'text-warn' : undefined} note={`${percent(equity > 0 ? s.plannedRiskBase / equity : null)} of portfolio value`} />
                    <StatTile label="Positions without stop" value={String(s.withoutStop.length)} tone={s.withoutStop.length ? 'text-warn' : undefined} note="Their risk is not bounded by a plan" />
                    <StatTile label="Gross exposure" value={percent(view.exposure.grossOfEquity)} note={money(view.exposure.gross, base, { compact: true })} />
                    <StatTile label="Largest position" value={view.byInstrument[0] ? percent(view.byInstrument[0].weight) : '—'} note={view.byInstrument[0]?.key ?? 'No priced positions'} />
                </div>
                <PartialNote view={view} />
            </div>

            {hasBroker && (
                <Panel title="Broker stop coverage" sub="Working IBKR stop orders per position. OCA groups count once (the stop that triggers first); conditional orders and stops of unfilled brackets are not counted as protection." className="mb-3">
                    {brokerRows.length === 0 ? <p className="p-4 text-[13px] text-faint">No IBKR positions.</p> : (
                        <div className="overflow-x-auto rounded-[14px]">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Instrument</th>
                                        <th className="is-num">Price</th>
                                        <th><span className="tm-actual">Broker</span> stops</th>
                                        <th className="is-num">Covered</th>
                                        <th className="is-num">Risk to stop ({base})</th>
                                        <th className="is-num">P&amp;L at stop</th>
                                        <th className="is-num">Unprotected</th>
                                        <th className="is-num"><span className="tm-planned">Planned</span> stop</th>
                                        <th className="is-num">Original risk</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {brokerRows.map((r) => {
                                        const c = broker.coverage[r.id];
                                        const cv = c.coverage;
                                        const cur = r.instrument.currency;
                                        const excluded = cv.excluded.filter((e) => e.reason !== 'wrong_side');
                                        const earn = broker.earnings?.[r.id];
                                        return (
                                            <tr key={r.id}>
                                                <td>
                                                    <span className="mono font-semibold text-foreground">{r.instrument.symbol}</span> <span className="text-[11px] text-faint">{directionOf(r.quantity)} {quantity(Math.abs(r.quantity))}{r.instrument.multiplier !== 1 && ` ×${r.instrument.multiplier}`}</span>
                                                    {earn && <span className="mt-0.5 block"><span className="pill h-5 bg-warn/15 px-1.5 text-[10.5px] text-warn">Earnings {earn} ({daysTo(earn)}d)</span></span>}
                                                </td>
                                                <td className="is-num">{price(r.price.price, cur)}<span className="block"><DataStatusLabel status={r.price.status} asOf={r.price.asOf} source={r.price.source} /></span></td>
                                                <td className="text-[12.5px]">
                                                    {cv.stops.length === 0 ? <span className="text-warn">None</span> : cv.stops.map((x, i) => (
                                                        <span key={i} className="block">{x.orderType} {price(x.trigger, cur)}{x.limit !== null && ` / lmt ${price(x.limit, cur)}`} × {quantity(x.quantity)}{x.estimatedTrigger && <span className="text-faint"> (est.)</span>}</span>
                                                    ))}
                                                    {excluded.length > 0 && <span className="block text-[11px] text-faint">Not counted: {excluded.map((e) => EXCLUDED[e.reason]).join(', ')}</span>}
                                                    {cv.warnings.map((w, i) => <span key={i} className="block text-[11px] text-warn">{w}</span>)}
                                                </td>
                                                <td className={cn('is-num', cv.status === 'full' ? 'text-up' : 'text-warn')}>{cv.status === 'full' ? 'Full' : cv.status === 'partial' ? `Partial ${percent(cv.ratio)}` : 'None'}</td>
                                                <td className="is-num">{c.riskToStopBase === null ? (cv.riskToStop === null ? '—' : <span className="text-warn">No FX rate</span>) : money(c.riskToStopBase, base)}{cv.riskToStop !== null && cur !== base && <span className="block text-[11px] text-faint">{money(cv.riskToStop, cur)}</span>}</td>
                                                <td className={cn('is-num', toneOf(cv.pnlAtStop))}>{money(cv.pnlAtStop, cur, { signed: true })}</td>
                                                <td className="is-num">{cv.unprotectedQty > 0 ? <><span className="text-warn">{quantity(cv.unprotectedQty)}</span><span className="block text-[11px] text-faint">{c.unprotectedValueBase === null ? 'No price/FX' : money(c.unprotectedValueBase, base)}</span></> : '0'}</td>
                                                <td className="is-num">{price(r.plannedStop, cur)}{cv.proposedRiskOnUnprotected !== null && <span className="block text-[11px] text-faint">risk {money(cv.proposedRiskOnUnprotected, cur)}</span>}</td>
                                                <td className="is-num">{c.original ? <>{money(c.original.risk, cur)}<span className="block text-[11px] text-faint">stop {price(c.original.stop, cur)} on {quantity(c.original.entryQty)}</span></> : <span className="text-[11px] text-faint" title="Needs fills from the start of the holding and the first stop placed after entry">Not enough history</span>}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </Panel>
            )}

            {hasBroker && (
                <div className="mb-3 grid min-w-0 gap-3 lg:grid-cols-3">
                    <Panel title="Concentration" sub="Largest positions, share of priced positions"><AllocationBars slices={view.byInstrument} base={base} limit={6} /></Panel>
                    <Panel title="Sector" sub="IBKR industry, else Finnhub"><AllocationBars slices={broker.bySector} base={base} limit={8} /></Panel>
                    <Panel title="Currency exposure" sub="Positions by trading currency"><AllocationBars slices={view.byCurrency} base={base} /></Panel>
                </div>
            )}

            {hasBroker && (
                <Panel title="Pending orders" sub={broker.earnings === null ? 'Earnings dates unavailable right now (Finnhub calendar not reachable).' : 'Earnings warnings cover US-listed stocks with a scheduled report in the next 14 days.'} className="mb-3">
                    <OrdersTable orders={broker.orders} compact />
                </Panel>
            )}

            <Panel title="Risk by planned stop" sub="Your own planned stops (not orders), all positions. Sorted by money at risk. Risk from cost below zero means the stop locks in a gain.">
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
