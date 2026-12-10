import { Plus } from 'lucide-react';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { loadPortfolio } from '@/lib/terminal/portfolio.server';
import Panel from '@/components/Panel';
import StatTile from '@/components/terminal/StatTile';
import PositionsTable from '@/components/terminal/PositionsTable';
import PositionDialog from '@/components/terminal/PositionDialog';
import CashEditor from '@/components/terminal/CashEditor';
import AllocationBars from '@/components/terminal/AllocationBars';
import PartialNote from '@/components/terminal/PartialNote';
import { LocalTime } from '@/components/terminal/DataStatus';
import { money, toneOf } from '@/lib/terminal/format';
import { ASSET_TYPE_LABELS } from '@/lib/terminal/types';

export const dynamic = 'force-dynamic';

export default async function PortfolioPage() {
    const userId = await requireUserIdForRead();
    const view = await loadPortfolio(userId);
    const base = view.settings.baseCurrency;
    const s = view.summary;

    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Portfolio</h1>
                    <p className="page-sub">Manual positions · values in {base} · FX from Yahoo{view.fxAsOf && <> (oldest rate <LocalTime iso={view.fxAsOf} />)</>}</p>
                </div>
                <PositionDialog><button type="button" className="btn btn-primary"><Plus /> Add position</button></PositionDialog>
            </header>

            <div className="mb-3 flex flex-col gap-3">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <StatTile label="Total value" value={money(s.totalValueBase, base)} note="Cash + priced positions" />
                    <StatTile label="Market value" value={money(s.marketValueBase, base)} note={`${view.open.length} open position${view.open.length === 1 ? '' : 's'}`} />
                    <StatTile label="Unrealized P&L" value={money(s.unrealizedPnlBase, base, { signed: true })} tone={toneOf(s.unrealizedPnlBase)} />
                    <StatTile label="Realized P&L" value={money(s.realizedPnlBase, base, { signed: true })} tone={toneOf(s.realizedPnlBase)} note={`${view.closed.length} closed`} />
                </div>
                <PartialNote view={view} />
            </div>

            <div className="flex flex-col gap-3">
                <div className="flex min-w-0 flex-col gap-3">
                    <Panel title="Open positions" sub="Actual holdings you entered. Prices show their source and age.">
                        {view.open.length ? <PositionsTable rows={view.open} base={base} /> : (
                            <div className="empty-state">
                                <h3>No open positions</h3>
                                <p className="max-w-sm text-[13px]">Add what you hold, with its exchange and currency. Nothing is filled in for you.</p>
                                <PositionDialog><button type="button" className="btn btn-primary mt-3"><Plus /> Add position</button></PositionDialog>
                            </div>
                        )}
                    </Panel>
                    {view.closed.length > 0 && (
                        <Panel title="Closed positions" sub="Realized P&L from your entered exit prices.">
                            <PositionsTable rows={view.closed} base={base} closed />
                        </Panel>
                    )}
                </div>
                <div className="grid min-w-0 gap-3 lg:grid-cols-3">
                    <Panel title="Cash" sub={<>Available investment capital{view.cashUpdatedAt && <> · updated <LocalTime iso={view.cashUpdatedAt} /></>}</>}>
                        <CashEditor initial={view.cash.map(({ currency, amount }) => ({ currency, amount }))} />
                    </Panel>
                    <Panel title="By asset type"><AllocationBars slices={view.byAssetType} base={base} labels={ASSET_TYPE_LABELS} /></Panel>
                    <Panel title="By currency"><AllocationBars slices={view.byCurrency} base={base} /></Panel>
                </div>
            </div>
        </>
    );
}
