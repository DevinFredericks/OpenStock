import Link from 'next/link';
import { Radar, Target } from 'lucide-react';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { connectToDatabase } from '@/database/mongoose';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { watchlistListModel } from '@/database/models/watchlist-list.model';
import { getRun, listRuns } from '@/lib/analysis/run.server';
import { getSettings, loadOpportunities } from '@/lib/terminal/portfolio.server';
import Panel from '@/components/Panel';
import OpportunitiesTable from '@/components/terminal/OpportunitiesTable';
import ScreenerTable from '@/components/analysis/ScreenerTable';
import RunAnalysisButton from '@/components/analysis/RunAnalysisButton';
import { LocalTime } from '@/components/terminal/DataStatus';

export const dynamic = 'force-dynamic';

const TRIGGER_LABEL = { manual: 'Manual', pre_market: 'Pre-market', intraday: 'Intraday', post_market: 'Post-market' } as const;

// Deterministic screening of holdings, plans and watchlists, plus the Phase 1 plans-awaiting-entry table.
export default async function OpportunitiesPage() {
    const userId = await requireUserIdForRead();
    const db = await connectToDatabase();
    const settings = await getSettings(userId);
    const [plans, latest, runs, lists, profiles] = await Promise.all([
        loadOpportunities(userId, settings.nearEntryPercent / 100),
        getRun(userId),
        listRuns(userId, 10),
        watchlistListModel(db).find({ userId }, { name: 1 }).lean(),
        strategyProfileModel(db).find({ userId }, { name: 1 }).lean(),
    ]);
    const running = runs.find((r) => r.status === 'running');
    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Opportunities</h1>
                    <p className="page-sub">Rule-based screens over your holdings, plans and watchlists, computed from daily price history. Scores rank by how many weighted rules fired; they are not probabilities and say nothing about fundamental value.</p>
                </div>
                <RunAnalysisButton runningId={running?.id ?? null} />
            </header>

            <Panel
                title="Screener"
                sub={latest ? <>Run of <LocalTime iso={latest.startedAt} /> · {TRIGGER_LABEL[latest.trigger]} · {latest.counts.evaluated ?? 0} of {latest.counts.instruments ?? 0} evaluated, {latest.counts.ranked ?? 0} ranked{latest.status === 'partial' ? ' · some instruments failed (see run history)' : ''}. Thresholds and weights: <Link className="underline" href="/strategies">Strategies</Link>.</> : 'No analysis yet.'}
            >
                {latest && latest.results.length ? (
                    <ScreenerTable rows={latest.results} lists={lists.map((l) => ({ id: String(l._id), name: l.name }))} profiles={profiles.map((p) => ({ id: String(p._id), name: p.name }))} />
                ) : (
                    <div className="empty-state py-12">
                        <span className="empty-icon"><Radar className="size-5" /></span>
                        <h3>No analysis yet</h3>
                        <p className="max-w-sm text-[13px]">Run the analysis to screen your holdings, plans and watchlists. It uses free Yahoo daily history (split-adjusted) and needs about a year of sessions for full results.</p>
                    </div>
                )}
            </Panel>

            <Panel title="Plans awaiting entry" sub={`Live prices. "In range" means within ${settings.nearEntryPercent}% of the planned entry (Settings).`}>
                {plans.length ? <OpportunitiesTable rows={plans} /> : (
                    <div className="empty-state py-12">
                        <span className="empty-icon"><Target className="size-5" /></span>
                        <h3>No plans awaiting entry</h3>
                        <p className="max-w-sm text-[13px]">Plans with status Idea, Watching or Ready appear here. Create one from any stock page.</p>
                    </div>
                )}
            </Panel>

            <Panel title="Run history" sub="Manual and scheduled runs. Runs are kept about 13 months.">
                {runs.length ? (
                    <div className="overflow-x-auto">
                        <table className="data-table" data-testid="run-history">
                            <thead><tr><th>Started</th><th>Trigger</th><th>Status</th><th className="is-num">Evaluated</th><th className="is-num">Ranked</th><th className="is-num">Signals</th><th>Notes</th></tr></thead>
                            <tbody>
                                {runs.map((r) => (
                                    <tr key={r.id}>
                                        <td><LocalTime iso={r.startedAt} /></td>
                                        <td>{TRIGGER_LABEL[r.trigger]}</td>
                                        <td className={r.status === 'failed' ? 'text-down' : r.status === 'partial' ? 'text-warn' : r.status === 'running' ? 'text-brand-ink' : 'text-up'}>{r.status === 'running' ? `running ${r.progress.done}/${r.progress.total}` : r.status}</td>
                                        <td className="is-num">{r.counts.evaluated ?? '—'} / {r.counts.instruments ?? '—'}</td>
                                        <td className="is-num">{r.counts.ranked ?? '—'}</td>
                                        <td className="is-num">{r.counts.hits ?? '—'}</td>
                                        <td className="max-w-[420px] truncate text-[12px] text-faint" title={r.failures.join('\n')}>{r.failures.slice(0, 2).join('; ') || '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : <p className="p-4 text-[13px] text-faint">No runs yet.</p>}
            </Panel>
        </>
    );
}
