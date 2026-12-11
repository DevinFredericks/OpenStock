import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { connectToDatabase } from '@/database/mongoose';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { watchlistListModel } from '@/database/models/watchlist-list.model';
import { loadDeployment } from '@/lib/deploy/mandate.server';
import { getFxRates } from '@/lib/terminal/market.server';
import { loadOpportunities, getSettings } from '@/lib/terminal/portfolio.server';
import { money } from '@/lib/terminal/format';
import { COMMON_CURRENCIES } from '@/lib/terminal/types';
import Panel from '@/components/Panel';
import MandateCard from '@/components/deploy/MandateCard';
import NewMandate from '@/components/deploy/NewMandate';
import ReconcileQueue from '@/components/deploy/ReconcileQueue';
import SizingCalculator from '@/components/deploy/SizingCalculator';

export const dynamic = 'force-dynamic';

// Capital deployment: budgets with rules, what has been used, what is committed and what can still be deployed.
export default async function DeploymentPage() {
    const userId = await requireUserIdForRead();
    const db = await connectToDatabase();
    const settings = await getSettings(userId);
    const [view, lists, profiles, plans] = await Promise.all([
        loadDeployment(userId),
        watchlistListModel(db).find({ userId }, { name: 1 }).lean(),
        strategyProfileModel(db).find({ userId }, { name: 1 }).lean(),
        loadOpportunities(userId, settings.nearEntryPercent / 100),
    ]);
    const watchlists = [{ id: 'starred', name: 'Watchlist (starred)' }, ...lists.map((l) => ({ id: String(l._id), name: l.name }))];
    const profileOpts = profiles.map((p) => ({ id: String(p._id), name: p.name }));
    const currencies = [...new Set([...COMMON_CURRENCIES, ...plans.map((p) => p.instrument.currency)])];
    const bases = [...new Set([view.baseCurrency, ...view.mandates.map((m) => m.config.baseCurrency)])];
    const fx = Object.fromEntries(await Promise.all(bases.map(async (b) => [b, Object.fromEntries(Object.entries(await getFxRates(currencies, b)).map(([k, v]) => [k, v.rate]))] as const)));
    const active = view.mandates.filter((m) => m.status === 'active');

    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Capital Deployment</h1>
                    <p className="page-sub">Mandates allocate capital with explicit limits. Only real cash counts as deployable: margin and buying power never do. Pacing is optional, unused capital rolls forward, and not deploying is always a valid outcome.</p>
                </div>
            </header>

            <Panel title="Mandates" sub={view.mandates.length ? `${active.length} active · uncommitted cash: ${view.cashByAccount.filter((c) => c.uncommittedBase).map((c) => `${c.name} ${money(c.uncommittedBase, view.baseCurrency, { compact: true })}`).join(', ') || 'none recorded'}` : undefined}
                action={view.mandates.length ? <NewMandate accounts={view.accounts} watchlists={watchlists} profiles={profileOpts} baseCurrency={view.baseCurrency} /> : undefined}>
                {view.mandates.length ? (
                    <div className="grid gap-3 p-3">
                        {view.mandates.map((m) => <MandateCard key={m.id} m={m} accounts={view.accounts} watchlists={watchlists} profiles={profileOpts} />)}
                    </div>
                ) : (
                    <div className="p-4">
                        <p className="mb-3 text-[13px] text-faint">No mandates yet. A mandate is a budget with rules: currency, reserve, position and sector limits, risk per trade, minimum reward-to-risk and optional pacing.</p>
                        <NewMandate accounts={view.accounts} watchlists={watchlists} profiles={profileOpts} baseCurrency={view.baseCurrency} startOpen />
                    </div>
                )}
                {!!view.gaps.length && <p className="px-4 pb-3 text-[12px] text-faint">{view.gaps.join('; ')}</p>}
            </Panel>

            <Panel title="Position sizing" sub="Illustrative quantities from a risk budget, the mandate's limits and its deployable cash. Nothing here places or changes an order.">
                <SizingCalculator
                    fx={fx}
                    mandates={active.map((m) => ({
                        id: m.id, name: m.name, currency: m.config.baseCurrency, riskBudget: m.result.riskBudgetBase, riskBudgetReason: m.result.riskBudgetReason,
                        maxPosition: m.config.maxPositionPct !== null ? m.config.maxPositionPct * m.config.budget : null,
                        available: Math.max(0, Math.min(m.fundableNowBase, m.result.remainingBase)), exposureBySymbol: m.exposureBySymbol, minRewardRisk: m.config.minRewardRisk,
                    }))}
                    plans={plans.map((p) => ({ id: p.id, symbol: p.instrument.symbol, assetType: p.instrument.assetType, currency: p.instrument.currency, multiplier: p.instrument.multiplier, entry: p.entryHigh ?? p.entryLow, stop: p.stopLoss, target: p.target }))}
                />
            </Panel>

            <Panel title="Reconciliation" sub="Holdings, working buy orders and fills from the last 90 days not assigned to any mandate. Each can belong to one mandate only.">
                <ReconcileQueue items={view.unassigned} mandates={view.mandates.map((m) => ({ id: m.id, name: m.name, accountIds: m.config.accountIds, status: m.status }))} />
            </Panel>
        </>
    );
}
