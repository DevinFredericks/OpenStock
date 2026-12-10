import Link from 'next/link';
import { AlertTriangle, ArrowRight, Newspaper, Plus, Target } from 'lucide-react';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { getLatestBriefing, loadOpportunities, loadPortfolio } from '@/lib/terminal/portfolio.server';
import Panel from '@/components/Panel';
import StatTile from '@/components/terminal/StatTile';
import AllocationBars from '@/components/terminal/AllocationBars';
import PartialNote from '@/components/terminal/PartialNote';
import OpportunitiesTable from '@/components/terminal/OpportunitiesTable';
import PositionDialog from '@/components/terminal/PositionDialog';
import DataStatusLabel, { LocalTime } from '@/components/terminal/DataStatus';
import { ATTENTION_LABELS } from '@/lib/terminal/calc';
import { money, percent, price, toneOf } from '@/lib/terminal/format';
import { cn } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function CommandCenter() {
    const userId = await requireUserIdForRead();
    const view = await loadPortfolio(userId);
    const [opportunities, briefing] = await Promise.all([
        loadOpportunities(userId, view.settings.nearEntryPercent / 100),
        getLatestBriefing(userId),
    ]);
    const base = view.settings.baseCurrency;
    const s = view.summary;
    const e = view.exposure;
    const attention = view.open.filter((r) => r.attention.length > 0);
    const riskOfEquity = s.totalValueBase > 0 ? s.plannedRiskBase / s.totalValueBase : null;

    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Command Center</h1>
                    <p className="page-sub">Everything in {base} · <LocalTime iso={view.generatedAt} /></p>
                </div>
                <PositionDialog><button type="button" className="btn btn-ghost"><Plus /> Add position</button></PositionDialog>
            </header>

            <div className="mb-3 flex flex-col gap-3">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
                    <StatTile label="Portfolio value" value={money(s.totalValueBase, base)} note="Cash + priced positions" />
                    <StatTile label="Available capital" value={money(s.cashBase, base)} note={view.cash.length ? `${view.cash.length} cash balance${view.cash.length === 1 ? '' : 's'}` : <Link href="/portfolio" className="text-brand-ink">Add cash</Link>} />
                    <StatTile label="Invested capital" value={money(s.investedBase, base)} note="Cost basis of open positions" />
                    <StatTile label="Unrealized P&L" value={money(s.unrealizedPnlBase, base, { signed: true })} tone={toneOf(s.unrealizedPnlBase)} note={percent(s.investedBase ? s.unrealizedPnlBase / s.investedBase : null, { signed: true })} />
                    <StatTile label="Realized P&L" value={money(s.realizedPnlBase, base, { signed: true })} tone={toneOf(s.realizedPnlBase)} note={`${view.closed.length} closed position${view.closed.length === 1 ? '' : 's'}`} />
                    <StatTile
                        label="Risk to stops"
                        badge={<span className="tm-planned">Planned</span>}
                        value={money(s.plannedRiskBase, base)}
                        tone={s.plannedRiskBase > 0 ? 'text-warn' : undefined}
                        note={<>{percent(riskOfEquity)} of portfolio{s.withoutStop.length > 0 && <> · <span className="text-warn">{s.withoutStop.length} without a stop</span></>}</>}
                    />
                </div>
                <PartialNote view={view} />
            </div>

            <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
                <div className="flex min-w-0 flex-col gap-3">
                    <Panel title="Positions requiring attention" sub={`Breached or near a planned stop (within ${view.settings.nearStopPercent}%), target reached, no stop, or no fresh price.`}>
                        {attention.length === 0 ? (
                            <div className="empty-state py-8">
                                <h3>{view.open.length ? 'Nothing needs attention' : 'No open positions'}</h3>
                                {!view.open.length && <Link href="/portfolio" className="btn btn-ghost mt-2">Go to Portfolio <ArrowRight /></Link>}
                            </div>
                        ) : (
                            <ul className="row-list">
                                {attention.map((r) => (
                                    <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                                        <AlertTriangle className={cn('size-4', r.attention.includes('stop_breached') ? 'text-down' : 'text-warn')} />
                                        <span className="min-w-28">
                                            <span className="mono font-semibold text-foreground">{r.instrument.symbol}</span>{' '}
                                            <span className="text-[11px] text-faint">{r.instrument.exchange}</span>
                                        </span>
                                        <span className="flex flex-1 flex-wrap gap-1">
                                            {r.attention.map((a) => <span key={a} className={cn('pill h-6 px-2', a === 'stop_breached' || a === 'near_stop' ? 'is-down' : a === 'target_reached' ? 'is-up' : '')}>{ATTENTION_LABELS[a]}</span>)}
                                        </span>
                                        <span className="num text-right text-[13px]">
                                            {price(r.price.price, r.instrument.currency)}
                                            <span className="block"><DataStatusLabel status={r.price.status} asOf={r.price.asOf} source={r.price.source} /></span>
                                        </span>
                                        <span className="num w-36 text-right text-[12.5px] text-faint">Stop {price(r.plannedStop)} · Target {price(r.plannedTarget)}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </Panel>

                    <Panel
                        title="Watchlist opportunities"
                        sub={`Plans in idea, watching or ready status, nearest to their planned entry first. "In range" = within ${view.settings.nearEntryPercent}%.`}
                        action={<Link href="/opportunities" className="btn btn-ghost">All <ArrowRight /></Link>}
                    >
                        {opportunities.length ? <OpportunitiesTable rows={opportunities.slice(0, 8)} compact /> : (
                            <div className="empty-state py-8">
                                <span className="empty-icon"><Target className="size-5" /></span>
                                <h3>No investment plans yet</h3>
                                <p className="max-w-sm text-[13px]">Open any stock page and fill in its Investment Plan: entry range, stop, target and thesis.</p>
                            </div>
                        )}
                    </Panel>
                </div>

                <div className="flex min-w-0 flex-col gap-3">
                    <Panel title="Exposure" sub="Priced positions, as a share of portfolio value">
                        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 p-4 text-[13px]">
                            <div><dt className="kicker">Long</dt><dd className="num mt-0.5 font-semibold text-foreground">{money(e.long, base, { compact: true })}</dd></div>
                            <div><dt className="kicker">Short</dt><dd className="num mt-0.5 font-semibold text-foreground">{money(e.short, base, { compact: true })}</dd></div>
                            <div><dt className="kicker">Net</dt><dd className="num mt-0.5 font-semibold text-foreground">{percent(e.netOfEquity)}</dd></div>
                            <div><dt className="kicker">Gross</dt><dd className="num mt-0.5 font-semibold text-foreground">{percent(e.grossOfEquity)}</dd></div>
                            <div className="col-span-2"><dt className="kicker">Cash</dt><dd className="num mt-0.5 font-semibold text-foreground">{percent(s.totalValueBase > 0 ? s.cashBase / s.totalValueBase : null)}</dd></div>
                        </dl>
                    </Panel>
                    <Panel title="Allocation" sub="By instrument"><AllocationBars slices={view.byInstrument} base={base} limit={6} /></Panel>
                    <Panel title="Latest briefing" sub={briefing ? <><LocalTime iso={briefing.generatedAt} />{briefing.provider && <> · {briefing.provider}{briefing.model && ` (${briefing.model})`}</>}</> : 'Daily briefings arrive in Phase 3'}>
                        {briefing ? (
                            <div className="p-4">
                                <h3 className="font-semibold text-foreground">{briefing.title}</h3>
                                <p className="mt-2 line-clamp-6 whitespace-pre-line text-[13px] text-muted-foreground">{briefing.body}</p>
                                <Link href="/briefings" className="btn btn-ghost mt-3">Read <ArrowRight /></Link>
                            </div>
                        ) : (
                            <div className="empty-state py-8">
                                <span className="empty-icon"><Newspaper className="size-5" /></span>
                                <h3>No briefing yet</h3>
                                <p className="max-w-xs text-[13px]">Nothing is generated in Phase 1, so nothing is shown.</p>
                            </div>
                        )}
                    </Panel>
                </div>
            </div>
        </>
    );
}
