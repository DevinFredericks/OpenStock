import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'dotenv/config';

/**
 * Analysis runs, locking, snapshots and mandate bookkeeping against the configured MongoDB, with a throwaway user
 * that is removed afterwards. Uses live Yahoo history. Skipped by default. Run with:
 *   LIVE_MARKET_DATA=1 npx vitest run __tests__/analysis-db.live.test.ts
 */
const live = !!process.env.LIVE_MARKET_DATA;
const userId = `phase3-test-${Date.now()}`;

describe.skipIf(!live)('analysis runs and mandates (live DB)', () => {
    beforeAll(async () => {
        const { connectToDatabase } = await import('@/database/mongoose');
        const db = await connectToDatabase();
        const { watchlistModel } = await import('@/database/models/watchlist.model');
        await watchlistModel(db).create([{ userId, symbol: 'AAPL', company: 'Apple' }, { userId, symbol: 'MSFT', company: 'Microsoft' }, { userId, symbol: 'VOD.L', company: 'Vodafone' }]);
    });

    afterAll(async () => {
        const mongoose = (await import('mongoose')).default;
        const names = ['watchlists', 'portfolioaccounts', 'positions', 'instruments', 'screenruns', 'contextsnapshots', 'mandates', 'mandateassignments', 'analysissettings', 'terminalsettings', 'investmentplans'];
        for (const n of names) await mongoose.connection.db!.collection(n).deleteMany({ userId });
        await mongoose.connection.db!.collection('joblocks').deleteMany({ _id: `analysis:${userId}` as never });
        await mongoose.disconnect();
    });

    it('a lease lock admits one owner until released or expired', async () => {
        const { acquireLock, releaseLock } = await import('@/lib/analysis/run.server');
        const name = `analysis:${userId}`;
        expect(await acquireLock(name, 'a')).toBe(true);
        expect(await acquireLock(name, 'b')).toBe(false);
        expect(await acquireLock(name, 'a')).toBe(true); // renewal by the owner
        await releaseLock(name, 'a');
        expect(await acquireLock(name, 'b')).toBe(true);
        expect(await acquireLock(name, 'c', new Date(Date.now() + 11 * 60_000))).toBe(true); // lease expired
        await releaseLock(name, 'c');
    });

    it('runs the analysis end to end; overlapping runs and repeated slots are refused', async () => {
        const { startAnalysisRun, getRun } = await import('@/lib/analysis/run.server');
        const first = startAnalysisRun(userId, 'manual', { wait: true });
        await new Promise((r) => setTimeout(r, 300));
        const second = await startAnalysisRun(userId, 'manual');
        expect(second).toMatchObject({ started: false, reason: 'busy' });
        const r = await first;
        expect(r.started).toBe(true);
        const run = await getRun(userId, r.started ? r.runId : null);
        expect(run?.status).toBe('ok');
        expect(run?.counts).toMatchObject({ instruments: 3, evaluated: 3, failed: 0 });
        const aapl = run!.results.find((x) => x.symbol === 'AAPL')!;
        expect(aapl.history.provider).toBe('yahoo');
        expect(aapl.evaluation?.sma[200]).toBeGreaterThan(0);
        expect(aapl.evaluation?.relativeStrength?.benchmark).toBe('SPY');
        expect(aapl.screens?.rankable).toBe(true);
        // A bare watchlist symbol has no expected currency: London pence are kept as GBp and flagged, never read as pounds
        const vod = run!.results.find((x) => x.symbol === 'VOD.L')!;
        expect(vod.currency).toBe('GBp');
        expect(vod.evaluation?.warnings.join(' ')).toMatch(/GBp \(pence/);

        const { connectToDatabase } = await import('@/database/mongoose');
        const { contextSnapshotModel } = await import('@/database/models/context-snapshot.model');
        const snap = await contextSnapshotModel(await connectToDatabase()).findOne({ userId }).lean();
        expect(snap?.schemaVersion).toBe('2.0');
        expect(snap?.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect((snap?.context as { analysis: unknown[] }).analysis).toHaveLength(3);

        const slotA = await startAnalysisRun(userId, 'post_market', { slot: 'US:2026-12-11:post_market:16:30', wait: true });
        expect(slotA.started).toBe(true);
        const slotB = await startAnalysisRun(userId, 'post_market', { slot: 'US:2026-12-11:post_market:16:30' });
        expect(slotB).toMatchObject({ started: false, reason: 'slot_done' });
    }, 120_000);

    it('a position, order or fill can belong to one mandate only; the ledger counts an assigned holding once', async () => {
        const { connectToDatabase } = await import('@/database/mongoose');
        const db = await connectToDatabase();
        const { mandateModel } = await import('@/database/models/mandate.model');
        const { mandateAssignmentModel } = await import('@/database/models/mandate-assignment.model');
        const { instrumentModel } = await import('@/database/models/instrument.model');
        const { positionModel } = await import('@/database/models/position.model');
        const { getOrCreateDefaultAccount } = await import('@/lib/terminal/portfolio.server');
        const { loadDeployment } = await import('@/lib/deploy/mandate.server');
        const account = await getOrCreateDefaultAccount(userId);
        const inst = await instrumentModel(db).create({ userId, assetType: 'stock', symbol: 'AAPL', exchange: 'NASDAQ', currency: 'USD', name: 'Apple', dataSymbol: 'AAPL' });
        const pos = await positionModel(db).create({ userId, accountId: account._id, instrumentId: inst._id, source: 'manual', status: 'open', quantity: 10, avgCost: 200, fees: 0, plannedStop: 180 });
        const base = { userId, budget: 50_000, baseCurrency: 'USD', startDate: '2026-12-01', riskPerTrade: { basis: 'budget', value: 0.01 }, accountIds: [String(account._id)], minCashReserve: 1_000 };
        const m1 = await mandateModel(db).create({ ...base, name: 'Core' });
        const m2 = await mandateModel(db).create({ ...base, name: 'Growth', priority: 200 });
        const Assign = mandateAssignmentModel(db);
        await Assign.create({ userId, mandateId: String(m1._id), kind: 'position', ref: String(pos._id), accountId: String(account._id), opening: { asOf: new Date(), conid: null, instrumentId: String(inst._id), quantity: 10, costLocal: 2_000, currency: 'USD', costBase: 2_000, fxRate: 1 } });
        await expect(Assign.create({ userId, mandateId: String(m2._id), kind: 'position', ref: String(pos._id), accountId: String(account._id) })).rejects.toMatchObject({ code: 11000 });

        const view = await loadDeployment(userId);
        const core = view.mandates.find((m) => m.name === 'Core')!;
        const growth = view.mandates.find((m) => m.name === 'Growth')!;
        expect(core.result.purchasesBase).toBe(2_000);
        expect(core.result.remainingBase).toBe(50_000 - 2_000 - 1_000);
        expect(core.result.exposureBase).toBeGreaterThan(0); // AAPL valued at the live price
        expect(core.result.riskUnknown).toEqual([]); // the planned stop gives a risk estimate
        expect(growth.result.purchasesBase).toBe(0);
        expect(view.unassigned.some((u) => u.ref === String(pos._id))).toBe(false);
        // No cash recorded in the manual account: nothing is fundable, and nothing is invented
        expect(core.fundableNowBase + growth.fundableNowBase).toBe(0);
        expect(core.environment).toBe('manual');
    }, 60_000);
});
