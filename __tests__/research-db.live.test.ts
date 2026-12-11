import 'dotenv/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Phase 4 against the configured MongoDB and live public data, with a throwaway user and the DEMO provider (no AI
 * calls, nothing leaves the computer). Opt-in:
 *   LIVE_MARKET_DATA=1 npx vitest run __tests__/research-db.live.test.ts
 */
const live = !!process.env.LIVE_MARKET_DATA;
const userId = `phase4-test-${Date.now()}`;
const demoSettings = async () => {
    const { getAiSettings } = await import('@/lib/ai/client.server');
    const s = await getAiSettings(userId);
    return { ...s, defaultTask: { provider: 'demo', model: '' }, depth: 'comprehensive' as const, preferences: { ...s.preferences, maxInstrumentsPerRun: 3 } };
};

describe.skipIf(!live)('research engine, records and jobs (live DB, demo provider)', () => {
    beforeAll(async () => {
        const { connectToDatabase } = await import('@/database/mongoose');
        const db = await connectToDatabase();
        const { instrumentModel } = await import('@/database/models/instrument.model');
        const { positionModel } = await import('@/database/models/position.model');
        const { watchlistModel } = await import('@/database/models/watchlist.model');
        const { portfolioAccountModel } = await import('@/database/models/portfolio-account.model');
        const { mandateModel } = await import('@/database/models/mandate.model');
        const { getOrCreateDefaultAccount } = await import('@/lib/terminal/portfolio.server');
        const account = await getOrCreateDefaultAccount(userId);
        await portfolioAccountModel(db).updateOne({ _id: account._id }, { $set: { cash: [{ currency: 'USD', amount: 100_000 }], cashUpdatedAt: new Date() } });
        const inst = await instrumentModel(db).create({ userId, assetType: 'stock', symbol: 'MSFT', exchange: 'NASDAQ', currency: 'USD', name: 'Microsoft', dataSymbol: 'MSFT' });
        await positionModel(db).create({ userId, accountId: account._id, instrumentId: inst._id, source: 'manual', status: 'open', quantity: 10, avgCost: 300, fees: 0, plannedStop: 280 });
        await watchlistModel(db).create([{ userId, symbol: 'AAPL', company: 'Apple' }, { userId, symbol: 'NVDA', company: 'NVIDIA' }]);
        await mandateModel(db).create({ userId, name: 'Test sleeve', budget: 50_000, baseCurrency: 'USD', startDate: '2026-12-01', riskPerTrade: { basis: 'budget', value: 0.005 }, accountIds: [String(account._id)], minCashReserve: 1_000, maxPositionPct: 0.2, maxAggregateRiskPct: 0.05, minRewardRisk: 2 });
    });

    afterAll(async () => {
        const mongoose = (await import('mongoose')).default;
        const names = ['watchlists', 'portfolioaccounts', 'positions', 'instruments', 'mandates', 'mandateassignments', 'analysissettings', 'terminalsettings', 'investmentplans', 'aisettings', 'aiusages', 'researchjobs', 'researchtaskcaches', 'monitors', 'monitorfindings', 'journalentries', 'appnotifications', 'contextsnapshots', 'screenruns'];
        for (const n of names) await mongoose.connection.db!.collection(n).deleteMany({ userId });
        // Immutable collections: removed through the driver (the model refuses without allowPurge)
        for (const n of ['researchreports', 'recommendations', 'recommendationdecisions']) await mongoose.connection.db!.collection(n).deleteMany({ userId });
        await mongoose.connection.db!.collection('joblocks').deleteMany({ _id: `research:${userId}` as never });
        await mongoose.disconnect();
    });

    let reportId = '';
    let recId = '';

    it('runs a comprehensive single-asset research cycle end to end, with evidence, verification and validation', async () => {
        const { runResearch } = await import('@/lib/research/engine.server');
        const steps: string[] = [];
        const out = await runResearch(userId, { mode: 'asset', symbol: 'AAPL', depth: 'comprehensive' }, { jobId: null, step: async (id, s) => { steps.push(`${id}:${s}`); }, log: async () => {}, cancelled: async () => false }, { settings: await demoSettings() });
        expect(out.status).toBe('complete');
        reportId = out.reportId;
        const { connectToDatabase } = await import('@/database/mongoose');
        const db = await connectToDatabase();
        const { researchReportModel } = await import('@/database/models/research-report.model');
        const rep = await researchReportModel(db).findById(reportId).lean();
        expect(rep).toMatchObject({ status: 'complete', demo: true, depth: 'comprehensive', mode: 'asset' });
        expect(rep!.usage).toMatchObject({ external: false, costUsd: 0 });
        expect(rep!.evidence.some((e) => e.kind === 'fundamentals' && e.publisher === 'SEC EDGAR')).toBe(true);
        expect(rep!.evidence.some((e) => e.kind === 'technical')).toBe(true);
        expect(rep!.regime).toBeTruthy();
        expect(rep!.tasks.map((t) => t.task)).toEqual(expect.arrayContaining(['macro', 'fundamental', 'technical', 'catalyst', 'strategist']));
        expect(steps).toEqual(expect.arrayContaining(['strategist:AAPL:done']));
        // The portfolio evidence carries no account identifiers or amounts (not shared by default)
        const pf = rep!.evidence.find((e) => e.kind === 'portfolio')!;
        expect(JSON.stringify(pf.data)).not.toMatch(/accountId|"quantity"|100000/);

        const { recommendationModel } = await import('@/database/models/recommendation.model');
        const rec = await recommendationModel(db).findOne({ userId, reportId }).lean();
        expect(rec).toBeTruthy();
        recId = String(rec!._id);
        expect(rec!.demo).toBe(true);
        expect(rec!.proposal.schemaVersion).toBe('proposal-1');
        expect(rec!.proposal.statusReasons[0]).toMatch(/DEMO analysis/);
        expect(rec!.proposal.status).not.toBe('actionable'); // demo output is never actionable
        expect(rec!.proposal.price.value).toBeGreaterThan(0);
        expect(rec!.proposal.checks.length).toBeGreaterThan(3);
        expect(rec!.environment).toBe('manual');
    }, 240_000);

    it('recommendations and reports are immutable; decisions are separate, append-only records', async () => {
        const { connectToDatabase } = await import('@/database/mongoose');
        const db = await connectToDatabase();
        const { recommendationModel } = await import('@/database/models/recommendation.model');
        const { researchReportModel } = await import('@/database/models/research-report.model');
        const { recommendationDecisionModel } = await import('@/database/models/recommendation-decision.model');
        await expect(recommendationModel(db).updateOne({ _id: recId }, { $set: { 'proposal.action': 'initiate' } })).rejects.toThrow(/immutable/);
        await expect(recommendationModel(db).findOneAndUpdate({ _id: recId }, { $set: { symbol: 'X' } })).rejects.toThrow(/immutable/);
        await expect(recommendationModel(db).deleteOne({ _id: recId })).rejects.toThrow(/immutable/);
        const doc = await recommendationModel(db).findById(recId);
        doc!.symbol = 'CHANGED';
        await expect(doc!.save()).rejects.toThrow(/immutable/);
        await expect(researchReportModel(db).updateOne({ _id: reportId }, { $set: { status: 'complete' } })).rejects.toThrow(/immutable/);
        const D = recommendationDecisionModel(db);
        await D.create({ userId, recommendationId: recId, decision: 'reject', reason: 'demo', createdAt: new Date(Date.now() - 1000) });
        await D.create({ userId, recommendationId: recId, decision: 'accept', reason: 'changed my mind', createdAt: new Date() });
        expect((await D.find({ userId, recommendationId: recId }).sort({ createdAt: -1 }).lean())[0].decision).toBe('accept');
        expect((await recommendationModel(db).findById(recId).lean())!.symbol).toBe('AAPL');
    });

    it('a second run supersedes rather than overwrites, and reuses cached public data', async () => {
        const { runResearch } = await import('@/lib/research/engine.server');
        const out = await runResearch(userId, { mode: 'asset', symbol: 'AAPL', depth: 'quick' }, undefined, { settings: await demoSettings() });
        const { connectToDatabase } = await import('@/database/mongoose');
        const db = await connectToDatabase();
        const { recommendationModel } = await import('@/database/models/recommendation.model');
        const { researchReportModel } = await import('@/database/models/research-report.model');
        const recs = await recommendationModel(db).find({ userId, symbol: 'AAPL' }).sort({ createdAt: 1 }).lean();
        expect(recs).toHaveLength(2);
        expect(recs[1].supersedes).toBe(recId);
        const rep = await researchReportModel(db).findById(out.reportId).lean();
        expect(rep!.previousReportId).toBe(reportId);
        expect(rep!.evidence.filter((e) => e.publisher === 'SEC EDGAR').every((e) => e.cache === 'cached')).toBe(true);
    }, 120_000);

    it('a briefing job: progress steps, one at a time per user, unique slots, no duplicate after completion', async () => {
        const { connectToDatabase } = await import('@/database/mongoose');
        const db = await connectToDatabase();
        const { aiSettingsModel } = await import('@/database/models/ai-settings.model');
        await aiSettingsModel(db).create({ userId, defaultTask: { provider: 'demo', model: '' }, preferences: { interests: '', defaultTimeframe: 'position', maxInstrumentsPerRun: 2 } });
        const { startJob, getJob } = await import('@/lib/research/jobs.server');
        const slot = `brief:US:2026-12-11:post_market:16:45:${userId}`;
        const first = startJob(userId, { kind: 'briefing', briefing: 'post_market' }, { trigger: 'scheduled', slot, wait: true });
        await new Promise((r) => setTimeout(r, 400));
        const overlap = await startJob(userId, { kind: 'research', request: { mode: 'asset', symbol: 'MSFT' } });
        expect(overlap).toMatchObject({ started: false, reason: 'busy' });
        const r = await first;
        expect(r.started).toBe(true);
        const job = await getJob(userId, r.started ? r.jobId : '');
        expect(job?.status).toBe('complete');
        expect(job?.steps.map((s) => s.id)).toEqual(expect.arrayContaining(['context', 'monitors', 'macro_data', 'portfolio', 'briefing']));
        expect(job?.reportId).toBeTruthy();
        expect(await startJob(userId, { kind: 'briefing', briefing: 'post_market' }, { trigger: 'scheduled', slot })).toMatchObject({ started: false, reason: 'slot_done' });
        const { researchReportModel } = await import('@/database/models/research-report.model');
        const brief = await researchReportModel(db).findById(job!.reportId).lean();
        expect(brief).toMatchObject({ kind: 'briefing', status: 'complete' });
        expect(Object.keys(brief!.sections)).toEqual(expect.arrayContaining(['briefing', 'capital', 'assets', 'portfolio']));
    }, 300_000);

    it('cancellation publishes nothing; interrupted jobs are recovered and never produce a report', async () => {
        const { startJob, cancelJob, getJob, recoverInterrupted } = await import('@/lib/research/jobs.server');
        const r = await startJob(userId, { kind: 'research', request: { mode: 'watchlist' } });
        expect(r.started).toBe(true);
        const id = r.started ? r.jobId : '';
        expect(await cancelJob(userId, id)).toBe(true);
        for (let i = 0; i < 120; i++) { const j = await getJob(userId, id); if (j && j.status !== 'running') break; await new Promise((x) => setTimeout(x, 1000)); }
        const j = await getJob(userId, id);
        expect(j?.status).toBe('cancelled');
        expect(j?.reportId).toBeNull();

        const { connectToDatabase } = await import('@/database/mongoose');
        const db = await connectToDatabase();
        const { researchJobModel } = await import('@/database/models/research-job.model');
        const stale = await researchJobModel(db).create({ userId, kind: 'briefing', mode: 'pre_market', trigger: 'scheduled', slot: `stale-${userId}`, status: 'running', heartbeatAt: new Date(Date.now() - 20 * 60_000), startedAt: new Date(Date.now() - 20 * 60_000) });
        expect(await recoverInterrupted()).toBeGreaterThanOrEqual(1);
        const after = await getJob(userId, String(stale._id));
        expect(after).toMatchObject({ status: 'interrupted', reportId: null });
    }, 180_000);

    it('spend limits are enforced from recorded usage before any call', async () => {
        const { connectToDatabase } = await import('@/database/mongoose');
        const db = await connectToDatabase();
        const { aiUsageModel } = await import('@/database/models/ai-usage.model');
        await aiUsageModel(db).create({ userId, at: new Date(), task: 'strategist', jobId: null, provider: 'anthropic', modelId: 'm', external: true, inputTokens: 1000, outputTokens: 1000, costUsd: 1.99, ok: true, errorKind: null, error: null, latencyMs: 10 });
        const { callStructured, getAiSettings } = await import('@/lib/ai/client.server');
        const { object, string } = await import('@/lib/ai/schema');
        const settings = { ...(await getAiSettings(userId)), privacy: { mode: 'external_allowed' as const, shareAmounts: false }, defaultTask: { provider: 'anthropic', model: 'm' }, prices: [{ provider: 'anthropic', model: 'm', inputPerMTokUsd: 3, outputPerMTokUsd: 15 }], limits: { dailyUsd: 2, monthlyUsd: 30, dailyRequests: 200, maxOutputTokens: 4000 } };
        let called = 0;
        await expect(callStructured({ userId, task: 'custom', system: 's', user: 'u'.repeat(3000), schema: object({ a: string() }), schemaName: 'x', forbidden: [], demo: () => ({ a: '' }), settings, deps: { fetchImpl: (async () => { called++; return new Response('{}'); }) as never, env: { ANTHROPIC_API_KEY: 'test-key-not-real-000000' } } })).rejects.toMatchObject({ kind: 'budget' });
        expect(called).toBe(0);
    });

    it('performance view keeps demo recommendations out of the track record', async () => {
        const { loadPerformance } = await import('@/lib/research/performance.server');
        const p = await loadPerformance(userId);
        expect(p.rows.length).toBeGreaterThanOrEqual(2);
        expect(p.rows.every((r) => r.demo)).toBe(true);
        expect(p.hypothetical.all.total).toBe(0);
        expect(p.rulesVersion).toBe('outcomes-1');
    }, 60_000);
});
