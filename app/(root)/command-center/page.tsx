import Link from 'next/link';
import { AlertTriangle, ArrowRight, Newspaper, Plus, Target } from 'lucide-react';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { getLatestBriefing, loadOpportunities, loadPortfolio } from '@/lib/terminal/portfolio.server';
import { loadBrokerView } from '@/lib/ibkr/view.server';
import { loadDeployment } from '@/lib/deploy/mandate.server';
import { getRun } from '@/lib/analysis/run.server';
import { SCREEN_LABELS, type ScreenId } from '@/lib/analysis/screens';
import BrokerStatusBar from '@/components/terminal/BrokerStatusBar';
import OrdersTable from '@/components/terminal/OrdersTable';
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
    const [opportunities, briefing, broker, latestRun] = await Promise.all([
        loadOpportunities(userId, view.settings.nearEntryPercent / 100),
        getLatestBriefing(userId),
        loadBrokerView(userId, view),
        getRun(userId),
    ]);
    const deployment = await loadDeployment(userId, new Date(), { portfolio: view, broker });
    const mandates = deployment.mandates.filter((m) => m.status === 'active');
    const highlights = (latestRun?.results ?? []).filter((r) => r.screens?.rankable && r.screens.hits.length).slice(0, 6);
    const t = broker.totals;
    const hasBroker = broker.status.linkedAccounts.length > 0;
    const stale = broker.status.dataStatus === 'stale';
    // Broker-side reasons a position needs a look: no or partial stop coverage, earnings soon
    const brokerFlags = (id: string) => {
        const c = broker.coverage[id]?.coverage;
        const flags: string[] = [];
        if (c?.status === 'none') flags.push('No broker stop');
        if (c?.status === 'partial') flags.push(`Stop covers ${Math.round(c.ratio * 100)}%`);
        if (c && c.overCoverQty > 0) flags.push('Stops exceed position');
        if (broker.earnings?.[id]) flags.push(`Earnings ${broker.earnings[id]}`);
        return flags;
    };
    const base = view.settings.baseCurrency;
    const s = view.summary;
    const e = view.exposure;
    const attention = view.open.filter((r) => r.attention.filter((a) => !(a === 'no_stop' && broker.coverage[r.id]?.coverage.status === 'full')).length > 0 || brokerFlags(r.id).length > 0);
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
                <BrokerStatusBar status={broker.status} />
                {hasBroker && (
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6" aria-label="Brokerage">
                        <StatTile label="Net liquidation" badge={<span className="tm-actual">IBKR</span>} value={money(t.netLiquidationBase, base)} tone={stale ? 'text-warn' : undefined} note={stale ? 'Stale: last successful sync' : 'Reported by IBKR'} />
                        <StatTile label="IBKR cash" value={money(t.brokerCashBase, base)} note={<>Settled {money(t.settledCashBase, base, { compact: true })}</>} />
                        <StatTile label="Buying power" value={money(t.buyingPowerBase, base)} note="Includes margin: not cash" />
                        <StatTile label="Committed to buy orders" value={money(t.committed.committedBase, base)} note={<>{t.committed.items.filter((i) => !i.conditional && i.amountBase !== null).length} pending buy{t.committed.conditionalBase > 0 && <> · +{money(t.committed.conditionalBase, base, { compact: true })} conditional</>}{t.committed.unknown.length > 0 && <span className="text-warn"> · {t.committed.unknown.length} not valued</span>}</>} />
                        <StatTile label="Uncommitted cash" value={money(t.uncommittedCashBase, base)} tone={t.uncommittedCashBase < 0 ? 'text-down' : undefined} note="All cash minus pending buys; no margin" />
                        <StatTile label="Risk to broker stops" value={money(t.remainingRiskBase, base)} tone={t.remainingRiskBase > 0 ? 'text-warn' : undefined} note={<>Unprotected {money(t.unprotectedValueBase, base, { compact: true })} · estimate</>} />
                    </div>
                )}
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
                    <StatTile label="Portfolio value" value={money(s.totalValueBase, base)} note="Cash + priced positions, all accounts" />
                    <StatTile label="Cash" value={money(s.cashBase, base)} note={view.cash.length ? `${view.cash.length} balance${view.cash.length === 1 ? '' : 's'}, manual + IBKR` : <Link href="/portfolio" className="text-brand-ink">Add cash</Link>} />
                    <StatTile label="Invested capital" value={money(s.investedBase, base)} note="Cost basis of open positions" />
                    <StatTile label="Unrealized P&L" value={money(s.unrealizedPnlBase, base, { signed: true })} tone={toneOf(s.unrealizedPnlBase)} note={percent(s.investedBase ? s.unrealizedPnlBase / s.investedBase : null, { signed: true })} />
                    <StatTile
                        label="Realized P&L"
                        value={money(s.realizedPnlBase + (broker.realizedFromExecutions.base ?? 0), base, { signed: true })}
                        tone={toneOf(s.realizedPnlBase + (broker.realizedFromExecutions.base ?? 0))}
                        note={`${view.closed.filter((r) => r.source === 'manual').length} manual closed${broker.realizedFromExecutions.count ? ` · ${broker.realizedFromExecutions.count} IBKR closing trades` : ''}`}
                    />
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
                    <Panel title="Positions requiring attention" sub={`Breached or near a planned stop (within ${view.settings.nearStopPercent}%), target reached, no stop, no fresh price${hasBroker ? ', missing or partial broker stop, or earnings within 14 days' : ''}.`}>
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
                                            {r.attention.filter((a) => !(a === 'no_stop' && broker.coverage[r.id]?.coverage.status === 'full')).map((a) => <span key={a} className={cn('pill h-6 px-2', a === 'stop_breached' || a === 'near_stop' ? 'is-down' : a === 'target_reached' ? 'is-up' : '')}>{a === 'no_stop' ? 'No planned stop' : ATTENTION_LABELS[a]}</span>)}
                                            {brokerFlags(r.id).map((f) => <span key={f} className="pill h-6 bg-warn/15 px-2 text-warn">{f}</span>)}
                                            <span className={r.source === 'ibkr' ? 'tm-actual' : 'pill h-6 px-2'}>{r.source === 'ibkr' ? 'IBKR' : 'Manual'}</span>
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

                    {hasBroker && (
                        <Panel title="Pending orders at IBKR" sub="Working buy and sell orders from every source. Read-only." action={<Link href="/portfolio" className="btn btn-ghost">All <ArrowRight /></Link>}>
                            <OrdersTable orders={broker.orders} compact />
                        </Panel>
                    )}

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

                    <Panel
                        title="Screener highlights"
                        sub={latestRun ? <>Ranked instruments with signals from the run of <LocalTime iso={latestRun.startedAt} />. Scores are heuristics, not probabilities.</> : 'No analysis run yet.'}
                        action={<Link href="/opportunities" className="btn btn-ghost">Screener <ArrowRight /></Link>}
                    >
                        {highlights.length ? (
                            <ul className="divide-y divide-border" data-testid="cc-highlights">
                                {highlights.map((r) => (
                                    <li key={r.key} className="flex items-center gap-3 p-3 text-[13px]">
                                        <span className="num w-8 text-end font-semibold text-foreground">{r.screens!.score}</span>
                                        <span className="mono w-20 truncate font-semibold text-foreground">{r.symbol}</span>
                                        <span className="flex min-w-0 flex-1 flex-wrap gap-1">{r.screens!.hits.slice(0, 3).map((h) => <span key={h.id} className="pill h-6 px-2 text-[11px]" title={h.detail}>{SCREEN_LABELS[h.id as ScreenId]}</span>)}</span>
                                    </li>
                                ))}
                            </ul>
                        ) : <p className="p-4 text-[13px] text-faint">{latestRun ? 'No ranked instrument triggered a screener.' : <>Run the analysis from <Link href="/opportunities" className="underline">Opportunities</Link>.</>}</p>}
                    </Panel>
                </div>

                <div className="flex min-w-0 flex-col gap-3">
                    <Panel title="Capital deployment" sub="Active mandates: what can still be deployed from real cash" action={<Link href="/deployment" className="btn btn-ghost">Manage <ArrowRight /></Link>}>
                        {mandates.length ? (
                            <ul className="divide-y divide-border" data-testid="cc-mandates">
                                {mandates.map((m) => (
                                    <li key={m.id} className="p-3 text-[13px]">
                                        <div className="flex items-baseline justify-between gap-2">
                                            <span className="truncate font-semibold text-foreground">{m.name}{m.environment === 'paper' && <span className="ml-1 text-[11px] text-warn">PAPER</span>}</span>
                                            <span className="num text-faint">{percent(m.result.progress)} deployed</span>
                                        </div>
                                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover"><div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(0, Math.min(100, m.result.progress * 100))}%` }} /></div>
                                        <div className="mt-1.5 grid grid-cols-3 gap-2 text-[12px]">
                                            <span><span className="block text-faint">Remaining</span><span className="num text-foreground">{money(m.result.remainingBase, m.config.baseCurrency, { compact: true })}</span></span>
                                            <span><span className="block text-faint">Fundable now</span><span className="num text-foreground">{money(m.fundableNowBase, m.config.baseCurrency, { compact: true })}</span></span>
                                            <span><span className="block text-faint">Committed</span><span className="num text-foreground">{money(m.result.committedBase, m.config.baseCurrency, { compact: true })}</span></span>
                                        </div>
                                        {m.result.violations.length > 0 && <p className="mt-1 text-[12px] text-warn"><AlertTriangle className="me-1 inline size-3.5" />{m.result.violations[0]}{m.result.violations.length > 1 ? ` (+${m.result.violations.length - 1} more)` : ''}</p>}
                                    </li>
                                ))}
                            </ul>
                        ) : <p className="p-4 text-[13px] text-faint">No active mandates. <Link href="/deployment" className="underline">Create one</Link> to track a budget, its limits and its pace.</p>}
                    </Panel>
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
                    <Panel title="Latest briefing" sub={briefing ? <><LocalTime iso={briefing.generatedAt} />{briefing.provider && <> · {briefing.provider}{briefing.model && ` (${briefing.model})`}</>}</> : 'AI briefings arrive in Phase 4'}>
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
                                <p className="max-w-xs text-[13px]">No AI briefings are generated before Phase 4, so nothing is shown.</p>
                            </div>
                        )}
                    </Panel>
                </div>
            </div>
        </>
    );
}
