import { Target } from 'lucide-react';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { getSettings, loadOpportunities } from '@/lib/terminal/portfolio.server';
import Panel from '@/components/Panel';
import OpportunitiesTable from '@/components/terminal/OpportunitiesTable';

export const dynamic = 'force-dynamic';

// Phase 1: your own plans ranked by distance to entry. Phase 3 adds AI screening on top.
export default async function OpportunitiesPage() {
    const userId = await requireUserIdForRead();
    const settings = await getSettings(userId);
    const rows = await loadOpportunities(userId, settings.nearEntryPercent / 100);
    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Opportunities</h1>
                    <p className="page-sub">Your investment plans that are not yet entered, nearest to their planned entry first. Automated screening arrives in Phase 3.</p>
                </div>
            </header>
            <Panel title="Plans awaiting entry" sub={`"In range" means within ${settings.nearEntryPercent}% of the planned entry (Settings).`}>
                {rows.length ? <OpportunitiesTable rows={rows} /> : (
                    <div className="empty-state py-12">
                        <span className="empty-icon"><Target className="size-5" /></span>
                        <h3>No plans awaiting entry</h3>
                        <p className="max-w-sm text-[13px]">Plans with status Idea, Watching or Ready appear here. Create one from any stock page.</p>
                    </div>
                )}
            </Panel>
        </>
    );
}
