import { Plus } from 'lucide-react';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { loadPortfolio } from '@/lib/terminal/portfolio.server';
import { loadBrokerView, loadReconciliation } from '@/lib/ibkr/view.server';
import Panel from '@/components/Panel';
import StatTile from '@/components/terminal/StatTile';
import PositionsTable from '@/components/terminal/PositionsTable';
import PositionDialog from '@/components/terminal/PositionDialog';
import CashEditor from '@/components/terminal/CashEditor';
import AllocationBars from '@/components/terminal/AllocationBars';
import PartialNote from '@/components/terminal/PartialNote';
import BrokerStatusBar from '@/components/terminal/BrokerStatusBar';
import OrdersTable from '@/components/terminal/OrdersTable';
import ReconcilePanel from '@/components/terminal/ReconcilePanel';
import { LocalTime } from '@/components/terminal/DataStatus';
import { money, percent, price, quantity, toneOf } from '@/lib/terminal/format';
import { ASSET_TYPE_LABELS } from '@/lib/terminal/types';
import { cn } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function PortfolioPage() {
    const userId = await requireUserIdForRead();
    const view = await loadPortfolio(userId);
    const [broker, reconcile] = await Promise.all([loadBrokerView(userId, view), loadReconciliation(userId, view)]);
    const base = view.settings.baseCurrency;
    const s = view.summary;
    const hasBroker = broker.status.linkedAccounts.length > 0;
    const brokerCash = view.cash.filter((c) => c.source === 'ibkr');
    const coverage = Object.fromEntries(Object.entries(broker.coverage).map(([id, c]) => [id, c.coverage]));
    const perf = broker.performance;
    const flows = broker.flows;

    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Portfolio</h1>
                    <p className="page-sub">{hasBroker ? 'Interactive Brokers and manual positions' : 'Manual positions'} · values in {base} · FX from Yahoo{view.fxAsOf && <> (oldest rate <LocalTime iso={view.fxAsOf} />)</>}</p>
                </div>
                <PositionDialog><button type="button" className="btn btn-primary"><Plus /> Add manual position</button></PositionDialog>
            </header>

            <div className="mb-3 flex flex-col gap-3">
                <BrokerStatusBar status={broker.status} />
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <StatTile label="Total value" value={money(s.totalValueBase, base)} note="Cash + priced positions, all accounts" />
                    <StatTile label="Market value" value={money(s.marketValueBase, base)} note={`${view.open.length} open position${view.open.length === 1 ? '' : 's'}`} />
                    <StatTile label="Unrealized P&L" value={money(s.unrealizedPnlBase, base, { signed: true })} tone={toneOf(s.unrealizedPnlBase)} />
                    <StatTile
                        label="Realized P&L"
                        value={money(s.realizedPnlBase + (broker.realizedFromExecutions.base ?? 0), base, { signed: true })}
                        tone={toneOf(s.realizedPnlBase + (broker.realizedFromExecutions.base ?? 0))}
                        note={<>{view.closed.filter((r) => r.source === 'manual').length} manual closed{broker.realizedFromExecutions.count > 0 && <> · {broker.realizedFromExecutions.count} IBKR closing trades</>}{broker.realizedFromExecutions.missingFx > 0 && <span className="text-warn"> · {broker.realizedFromExecutions.missingFx} without FX excluded</span>}</>}
                    />
                </div>
                <PartialNote view={view} />
            </div>

            <div className="flex flex-col gap-3">
                {reconcile.candidates.length + reconcile.merged.length > 0 && (
                    <Panel title="Reconcile manual and IBKR positions" sub="A manual position that matches an IBKR holding is counted twice until you link them. Your planned stop, target and notes move to the IBKR position only where it has none.">
                        <ReconcilePanel view={reconcile} />
                    </Panel>
                )}
                <Panel title="Open positions" sub="IBKR positions are read-only (edit your planned levels and notes only). Manual positions are what you entered. Prices show their source and age.">
                    {view.open.length ? <PositionsTable rows={view.open} base={base} coverage={hasBroker ? coverage : undefined} /> : (
                        <div className="empty-state">
                            <h3>No open positions</h3>
                            <p className="max-w-sm text-[13px]">Link Interactive Brokers in Settings, or add what you hold by hand. Nothing is filled in for you.</p>
                            <PositionDialog><button type="button" className="btn btn-primary mt-3"><Plus /> Add position</button></PositionDialog>
                        </div>
                    )}
                </Panel>
                {hasBroker && (
                    <Panel title="Working orders at IBKR" sub="Actual broker orders from every source (TWS, mobile, web and API clients). Read-only.">
                        <OrdersTable orders={broker.orders} />
                    </Panel>
                )}
                {view.closed.length > 0 && (
                    <Panel title="Closed positions" sub="Manual: realized P&L from your exit prices. IBKR: closed when no longer reported; realized P&L comes from executions.">
                        <PositionsTable rows={view.closed} base={base} closed />
                    </Panel>
                )}
                <div className="grid min-w-0 gap-3 lg:grid-cols-3">
                    <Panel title="Cash" sub={<>Actual cash balances{view.cashUpdatedAt && <> · manual updated <LocalTime iso={view.cashUpdatedAt} /></>}</>}>
                        {brokerCash.length > 0 && (
                            <ul className="flex flex-col gap-1.5 border-b border-line p-4 text-[13px]">
                                {brokerCash.map((c) => (
                                    <li key={`${c.accountId}-${c.currency}`} className="flex justify-between gap-2">
                                        <span><span className="tm-actual">IBKR</span> <span className="text-faint">{c.accountName}</span></span>
                                        <span className="num text-foreground">{money(c.amount, c.currency)}{c.currency !== base && <span className="block text-right text-[11px] text-faint">{c.amountBase === null ? 'No FX rate' : money(c.amountBase, base)}</span>}</span>
                                    </li>
                                ))}
                                <li className="text-[11.5px] text-faint">From IBKR, read-only. Negative = margin loan.</li>
                            </ul>
                        )}
                        <p className="px-4 pt-3 text-[12px] text-faint">Manual cash (outside IBKR)</p>
                        <CashEditor initial={view.manualCash} />
                    </Panel>
                    <Panel title="By asset type"><AllocationBars slices={view.byAssetType} base={base} labels={ASSET_TYPE_LABELS} /></Panel>
                    <Panel title="By currency"><AllocationBars slices={view.byCurrency} base={base} /></Panel>
                </div>

                {hasBroker && (
                    <div className="grid min-w-0 gap-3 lg:grid-cols-2">
                        <Panel title="Performance excluding deposits" sub={perf ? <>IBKR net liquidation, <LocalTime iso={perf.from} /> to <LocalTime iso={perf.to} /> · {perf.currency}</> : 'Needs at least two syncs'}>
                            {perf ? (
                                <dl className="grid grid-cols-2 gap-3 p-4 text-[13px]">
                                    <div><dt className="kicker">Start value</dt><dd className="num mt-0.5 text-foreground">{money(perf.startValue, perf.currency)}</dd></div>
                                    <div><dt className="kicker">End value</dt><dd className="num mt-0.5 text-foreground">{money(perf.endValue, perf.currency)}</dd></div>
                                    <div><dt className="kicker">Net deposits / withdrawals</dt><dd className="num mt-0.5 text-foreground">{money(perf.netFlows, perf.currency, { signed: true })}</dd></div>
                                    <div><dt className="kicker">Investment gain</dt><dd className={cn('num mt-0.5 font-semibold', toneOf(perf.gain))}>{money(perf.gain, perf.currency, { signed: true })} <span className="text-[12px]">({percent(perf.returnPct, { signed: true, digits: 2 })})</span></dd></div>
                                    <p className="col-span-2 text-[11.5px] text-faint">
                                        Return is Modified Dietz (deposits weighted by time invested).
                                        {!perf.flowsImported && <span className="text-warn"> Deposits and withdrawals haven&apos;t been imported (Flex), so any made in this period are counted as gains.</span>}
                                    </p>
                                </dl>
                            ) : <p className="p-4 text-[13px] text-faint">Performance is measured between stored snapshots (one per hour). It appears after the second sync in a different hour.</p>}
                        </Panel>
                        <Panel title="Cash flows" sub={flows ? `From Flex history · ${flows.currency}` : 'Import history in Settings › Interactive Brokers'}>
                            {flows ? (
                                <dl className="grid grid-cols-3 gap-3 p-4 text-[13px]">
                                    <div><dt className="kicker">Deposits</dt><dd className="num mt-0.5 text-foreground">{money(flows.deposits, flows.currency)}</dd></div>
                                    <div><dt className="kicker">Withdrawals</dt><dd className="num mt-0.5 text-foreground">{money(flows.withdrawals, flows.currency)}</dd></div>
                                    <div><dt className="kicker">Dividends</dt><dd className="num mt-0.5 text-foreground">{money(flows.dividends, flows.currency)}</dd></div>
                                    <div><dt className="kicker">Withholding tax</dt><dd className="num mt-0.5 text-foreground">{money(flows.withholdingTax, flows.currency)}</dd></div>
                                    <div><dt className="kicker">Interest</dt><dd className="num mt-0.5 text-foreground">{money(flows.interest, flows.currency)}</dd></div>
                                    <div><dt className="kicker">Fees</dt><dd className="num mt-0.5 text-foreground">{money(flows.fees, flows.currency)}</dd></div>
                                    {flows.missingFx > 0 && <p className="col-span-3 text-[11.5px] text-warn">{flows.missingFx} transaction(s) without an FX rate excluded.</p>}
                                </dl>
                            ) : <p className="p-4 text-[13px] text-faint">No cash transactions imported.</p>}
                        </Panel>
                    </div>
                )}

                {hasBroker && broker.recentExecutions.length > 0 && (
                    <Panel title="Recent executions" sub="Fills reported by IBKR (API) and Flex. Each fill is stored once, by its IBKR execution id.">
                        <div className="overflow-x-auto rounded-[14px]">
                            <table className="data-table">
                                <thead><tr><th>Time</th><th>Instrument</th><th>Side</th><th className="is-num">Qty</th><th className="is-num">Price</th><th className="is-num">Commission</th><th>Source</th></tr></thead>
                                <tbody>
                                    {broker.recentExecutions.map((e) => (
                                        <tr key={e.execId}>
                                            <td><LocalTime iso={e.time} /></td>
                                            <td className="mono text-foreground">{e.symbol}</td>
                                            <td className={e.side === 'BOT' ? 'text-up' : 'text-down'}>{e.side === 'BOT' ? 'Buy' : 'Sell'}</td>
                                            <td className="is-num">{quantity(e.shares)}</td>
                                            <td className="is-num">{price(e.price, e.currency)}</td>
                                            <td className="is-num">{e.commission === null ? '—' : money(e.commission, e.currency)}</td>
                                            <td className="text-[12px] text-faint">{e.sources.join(' + ')}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </Panel>
                )}
            </div>
        </>
    );
}
