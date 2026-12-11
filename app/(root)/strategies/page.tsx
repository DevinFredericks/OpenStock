import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { connectToDatabase } from '@/database/mongoose';
import { analysisSettingsModel } from '@/database/models/analysis-settings.model';
import { profileAssignmentModel } from '@/database/models/profile-assignment.model';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { watchlistListModel } from '@/database/models/watchlist-list.model';
import { getAnalysisSettings } from '@/lib/analysis/run.server';
import { nextSlot } from '@/lib/analysis/schedule';
import { schedulerState } from '@/lib/analysis/scheduler.server';
import { CALENDARS } from '@/lib/market-history/calendar';
import { PROFILE_TEMPLATES, type StrategyProfileData } from '@/lib/strategy/profiles';
import Panel from '@/components/Panel';
import ProfileEditor from '@/components/analysis/ProfileEditor';
import { AnalysisSettingsForm, TemplateButtons, WatchlistProfiles } from '@/components/analysis/StrategyControls';
import { LocalTime } from '@/components/terminal/DataStatus';

export const dynamic = 'force-dynamic';

export default async function StrategiesPage() {
    const userId = await requireUserIdForRead();
    const db = await connectToDatabase();
    const [profiles, lists, assignments, settings, raw] = await Promise.all([
        strategyProfileModel(db).find({ userId }).sort({ createdAt: 1 }).lean(),
        watchlistListModel(db).find({ userId }, { name: 1 }).lean(),
        profileAssignmentModel(db).find({ userId, targetType: 'watchlist' }).lean(),
        getAnalysisSettings(userId),
        analysisSettingsModel(db).findOne({ userId }).lean(),
    ]);
    const sched = schedulerState();
    const cal = CALENDARS[settings.schedule.calendar] ?? CALENDARS.US;
    const next = settings.schedule.enabled ? nextSlot(cal, settings.schedule, new Date()) : null;
    const saved = (raw?.screening ?? {}) as { thresholds?: Record<string, number>; weights?: Record<string, number> };
    const profileOptions = profiles.map((p) => ({ id: String(p._id), name: p.name }));

    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Strategies</h1>
                    <p className="page-sub">Strategy profiles set the technical rules, benchmark, risk and position limits used by screening, mandates and sizing. Fundamental criteria are stored for later research and are never treated as met.</p>
                </div>
            </header>

            <Panel title="Your strategy profiles" sub="Assign a profile to a plan (stock page), a watchlist (below) or a mandate (Capital Deployment).">
                {profiles.length ? (
                    <div className="grid gap-3 p-3">
                        {profiles.map((p) => <ProfileEditor key={String(p._id)} id={String(p._id)} profile={JSON.parse(JSON.stringify({ ...p, _id: undefined, userId: undefined })) as StrategyProfileData} />)}
                    </div>
                ) : <p className="p-4 text-[13px] text-faint">No profiles yet. Start from a template below and adjust it.</p>}
            </Panel>

            <Panel title="Templates" sub="Each creates an editable copy.">
                <TemplateButtons templates={PROFILE_TEMPLATES.map((t) => ({ key: t.templateKey!, name: t.name, description: t.description }))} />
            </Panel>

            <Panel title="Watchlist profiles" sub="Instruments on a watchlist use its profile unless their plan names another.">
                <WatchlistProfiles
                    watchlists={[{ id: 'starred', name: 'Watchlist (starred)' }, ...lists.map((l) => ({ id: String(l._id), name: l.name }))]}
                    profiles={profileOptions}
                    assigned={Object.fromEntries(assignments.map((a) => [a.targetId, a.profileId]))}
                />
            </Panel>

            <Panel
                title="Analysis settings"
                sub={<>Scheduler: {sched.running ? <>running in this server process{sched.lastTickAt ? <>, last check <LocalTime iso={sched.lastTickAt} /></> : ''}{sched.lastError ? <span className="text-down"> · last error: {sched.lastError}</span> : ''}</> : <span className="text-warn">not running in this process (MWT_SCHEDULER=off, or not the Node.js server)</span>}
                    {settings.schedule.enabled ? <> · next run {next ? <><LocalTime iso={next.at.toISOString()} /> ({next.kind.replace('_', '-')})</> : 'none in the next two weeks'}</> : ' · scheduled runs are off'}</>}
            >
                <AnalysisSettingsForm
                    calendars={Object.values(CALENDARS).filter((c) => !c.alwaysOpen).map((c) => ({ id: c.id, name: c.name }))}
                    initial={{ historySource: settings.historySource, benchmark: settings.benchmark, thresholds: saved.thresholds ?? {}, weights: saved.weights ?? {}, schedule: settings.schedule }}
                />
            </Panel>
        </>
    );
}
