import { describe, expect, it } from 'vitest';
import { stopCoverage, type CoverageOrder } from '@/lib/ibkr/coverage';
import { committedCapital, orderRole, uncommittedCash, type PendingOrder } from '@/lib/ibkr/orders';
import { baseCurrencyPnl, historicalCost, investmentGain, modifiedDietz, originalRisk, type Fill } from '@/lib/ibkr/history';
import { fieldsToCarry, reconcileCandidates } from '@/lib/ibkr/reconcile';
import { brokerDataStatus, clearedOrderFields, newExecutionIds, planOrders, planPositions, shouldApplySnapshot } from '@/lib/ibkr/sync-plan';
import { instrumentFromContract } from '@/lib/ibkr/mapping';
import { parseSnapshot, type IbContract } from '@/lib/ibkr/snapshot';

const order = (o: Partial<CoverageOrder>): CoverageOrder => ({
    permId: 1, orderId: 1, clientId: 0, parentId: null, action: 'SELL', orderType: 'STP', totalQuantity: 100, filled: 0, remaining: 100,
    lmtPrice: null, auxPrice: 90, trailStopPrice: null, trailingPercent: null, ocaGroup: null, hasConditions: false, active: true, ...o,
});
const longPos = { quantity: 100, avgCost: 80, multiplier: 1, price: 100 };

describe('stop coverage', () => {
    it('a single stop fully protects a long', () => {
        const c = stopCoverage(longPos, [order({})]);
        expect(c.status).toBe('full');
        expect(c.coveredQty).toBe(100);
        expect(c.riskToStop).toBe(1000); // (100 - 90) * 100
        expect(c.pnlAtStop).toBe(1000); // (90 - 80) * 100 locked in
        expect(c.unprotectedQty).toBe(0);
        expect(c.unprotectedValue).toBe(0);
    });

    it('partial coverage leaves an unprotected remainder with its exposure', () => {
        const c = stopCoverage({ ...longPos, plannedStop: 85 }, [order({ remaining: 40, totalQuantity: 40 })]);
        expect(c.status).toBe('partial');
        expect(c.coveredQty).toBe(40);
        expect(c.ratio).toBeCloseTo(0.4);
        expect(c.unprotectedQty).toBe(60);
        expect(c.unprotectedValue).toBe(6000);
        expect(c.proposedRiskOnUnprotected).toBe(900); // planned stop 85, not an order: (100-85)*60
    });

    it('OCA alternatives count once: the stop that triggers first', () => {
        const c = stopCoverage(longPos, [
            order({ permId: 1, remaining: 60, auxPrice: 90, ocaGroup: 'G' }),
            order({ permId: 2, remaining: 100, auxPrice: 85, ocaGroup: 'G' }),
        ]);
        expect(c.stops.map((s) => s.permId)).toEqual([1]);
        expect(c.coveredQty).toBe(60);
        expect(c.excluded).toEqual([{ permId: 2, reason: 'oca_alternative' }]);
    });

    it('independent stops add up, nearest first, never beyond the position', () => {
        const c = stopCoverage(longPos, [order({ permId: 1, remaining: 70, auxPrice: 85 }), order({ permId: 2, remaining: 70, auxPrice: 92 })]);
        expect(c.stops.map((s) => [s.permId, s.quantity])).toEqual([[2, 70], [1, 30]]);
        expect(c.overCoverQty).toBe(40);
        expect(c.warnings.some((w) => w.includes('more than the position'))).toBe(true);
        expect(c.riskToStop).toBe(8 * 70 + 15 * 30);
    });

    it('conditional orders, unfilled bracket children, wrong-side and non-stop orders do not protect', () => {
        const parent = order({ permId: 10, orderId: 50, action: 'BUY', orderType: 'LMT', auxPrice: null, lmtPrice: 95 });
        const c = stopCoverage(longPos, [
            order({ permId: 1, hasConditions: true }),
            order({ permId: 2, parentId: 50 }),
            order({ permId: 3, action: 'BUY' }),
            order({ permId: 4, orderType: 'LMT', lmtPrice: 130, auxPrice: null }),
            order({ permId: 5, active: false }),
        ], [parent]);
        expect(c.status).toBe('none');
        expect(c.excluded.map((e) => [e.permId, e.reason])).toEqual([[1, 'conditional'], [2, 'awaiting_entry'], [3, 'wrong_side']]);
        expect(c.unprotectedValue).toBe(10000);
    });

    it('a bracket child counts once its parent has filled', () => {
        const parent = order({ permId: 10, orderId: 50, action: 'BUY', orderType: 'LMT', remaining: 0, filled: 100, active: false });
        expect(stopCoverage(longPos, [order({ parentId: 50 })], [parent]).status).toBe('full');
    });

    it('short positions are protected by buy stops above the price', () => {
        const c = stopCoverage({ quantity: -10, avgCost: 250, multiplier: 1, price: 260 }, [order({ action: 'BUY', auxPrice: 300, remaining: 10 })]);
        expect(c.status).toBe('full');
        expect(c.riskToStop).toBe(400);
        expect(c.pnlAtStop).toBe(-500);
    });

    it('trailing stops use the reported trigger or an estimate, and stop-limits warn', () => {
        expect(stopCoverage(longPos, [order({ orderType: 'TRAIL', auxPrice: 5, trailStopPrice: 96 })]).stops[0]).toMatchObject({ trigger: 96, estimatedTrigger: false });
        const est = stopCoverage(longPos, [order({ orderType: 'TRAIL', auxPrice: null, trailingPercent: 10, trailStopPrice: null })]);
        expect(est.stops[0].trigger).toBeCloseTo(90);
        expect(est.stops[0].estimatedTrigger).toBe(true);
        const sl = stopCoverage(longPos, [order({ orderType: 'STP LMT', auxPrice: 90, lmtPrice: 89 })]);
        expect(sl.stops[0]).toMatchObject({ stopLimit: true, limit: 89 });
        expect(sl.warnings.join(' ')).toMatch(/may not fill/);
    });

    it('partially filled stop orders cover only their remaining quantity', () => {
        const c = stopCoverage(longPos, [order({ totalQuantity: 100, filled: 30, remaining: 70 })]);
        expect(c.coveredQty).toBe(70);
    });

    it('applies the contract multiplier', () => {
        const c = stopCoverage({ quantity: 2, avgCost: 12.5, multiplier: 100, price: 14.5 }, [order({ remaining: 2, auxPrice: 10 })]);
        expect(c.riskToStop).toBe(900);
    });
});

const pending = (o: Partial<PendingOrder>): PendingOrder => ({
    ...order({ action: 'BUY', orderType: 'LMT', lmtPrice: 100, auxPrice: null, remaining: 10, totalQuantity: 10 }),
    conid: 1, currency: 'USD', multiplier: 1, symbol: 'X', ...o,
});
const fx = (c: string) => ({ USD: 1, EUR: 1.1 } as Record<string, number>)[c] ?? null;

describe('committed capital', () => {
    it('counts limit buys at their limit and converts currency', () => {
        const r = committedCapital([pending({}), pending({ permId: 2, conid: 2, currency: 'EUR', lmtPrice: 50 })], new Map(), new Map(), fx);
        expect(r.committedBase).toBeCloseTo(1000 + 550);
    });

    it('uses the remaining quantity of a partially filled buy', () => {
        expect(committedCapital([pending({ totalQuantity: 40, filled: 15, remaining: 25, lmtPrice: 150 })], new Map(), new Map(), fx).committedBase).toBe(3750);
    });

    it('excludes covering buys, bracket children and sells; separates conditional buys', () => {
        const r = committedCapital([
            pending({ permId: 1, conid: 9 }), // covers a short
            pending({ permId: 2, parentId: 5 }),
            pending({ permId: 3, action: 'SELL' }),
            pending({ permId: 4, hasConditions: true }),
        ], new Map([[9, -10]]), new Map(), fx);
        expect(r.committedBase).toBe(0);
        expect(r.conditionalBase).toBe(1000);
    });

    it('counts one order per OCA group', () => {
        const r = committedCapital([pending({ permId: 1, ocaGroup: 'G', lmtPrice: 100 }), pending({ permId: 2, ocaGroup: 'G', lmtPrice: 120 })], new Map(), new Map(), fx);
        expect(r.committedBase).toBe(1200);
    });

    it('reports market orders without a price, or without FX, as unknown rather than zero', () => {
        const r = committedCapital([pending({ orderType: 'MKT', lmtPrice: null }), pending({ permId: 2, currency: 'JPY' })], new Map(), new Map([[1, null]]), fx);
        expect(r.committedBase).toBe(0);
        expect(r.unknown.map((u) => u.reason)).toEqual(['no price to value this order', 'no JPY exchange rate']);
    });

    it('uncommitted cash never adds margin', () => {
        expect(uncommittedCash(5000, 3000)).toBe(2000);
        expect(uncommittedCash(1000, 3000)).toBe(-2000);
        expect(uncommittedCash(null, 0)).toBeNull();
    });

    it('bracket children from TWS / mobile (no parentId, whyHeld "child") are neither protection nor commitments', () => {
        // Seen live: a buy with an attached stop, placed in TWS, reached the API with parentId 0
        const child = order({ permId: 2, whyHeld: 'child,trigger', auxPrice: 90 });
        const c = stopCoverage(longPos, [child]);
        expect(c.status).not.toBe('full');
        expect(c.coveredQty).toBe(0);
        expect(c.excluded).toEqual([{ permId: 2, reason: 'awaiting_entry' }]);
        expect(stopCoverage(longPos, [order({ whyHeld: 'trigger' })]).coveredQty).toBe(100); // a plain held stop still counts
        expect(committedCapital([pending({ whyHeld: 'child' })], new Map(), new Map(), fx).committedBase).toBe(0);
        expect(orderRole({ action: 'SELL', orderType: 'STP', whyHeld: 'child,trigger' }, 0)).toBe('attached_exit');
        expect(orderRole({ action: 'SELL', orderType: 'STP', whyHeld: 'child,trigger' }, 100)).toBe('attached_exit');
    });

    it('order roles', () => {
        expect(orderRole({ action: 'SELL', orderType: 'STP' }, 100)).toBe('exit_stop');
        expect(orderRole({ action: 'SELL', orderType: 'LMT' }, 100)).toBe('exit_limit');
        expect(orderRole({ action: 'BUY', orderType: 'LMT' }, 0)).toBe('entry');
        expect(orderRole({ action: 'BUY', orderType: 'STP' }, -10)).toBe('exit_stop');
    });
});

const fill = (f: Partial<Fill>): Fill => ({ time: '2026-01-01T10:00:00', side: 'BOT', shares: 10, price: 100, multiplier: 1, commission: 0, fxRateToBase: 1, ...f });

describe('historical FX cost', () => {
    it('FIFO lots at their own trade-date FX', () => {
        const c = historicalCost([
            fill({ time: '2026-01-01', shares: 10, price: 100, fxRateToBase: 1.0 }),
            fill({ time: '2026-02-01', shares: 10, price: 110, fxRateToBase: 1.2 }),
            fill({ time: '2026-03-01', side: 'SLD', shares: 10, price: 120, fxRateToBase: 1.1 }),
        ], 10);
        expect(c.complete).toBe(true);
        expect(c.costLocal).toBe(1100); // the Feb lot remains
        expect(c.costBase).toBeCloseTo(1320);
        const pnl = baseCurrencyPnl(1200, 1.1, c)!; // now 120 x 10 at 1.1
        expect(pnl.total).toBeCloseTo(1320 - 1320);
        expect(pnl.priceEffect).toBeCloseTo(110);
        expect(pnl.fxEffect).toBeCloseTo(-110);
    });

    it('includes fees in the lot cost', () => {
        expect(historicalCost([fill({ commission: -2 })], 10).costLocal).toBe(1002);
    });

    it('is incomplete when history does not reach the current quantity, or lacks FX', () => {
        const c = historicalCost([fill({ shares: 5 })], 10);
        expect(c.complete).toBe(false);
        expect(baseCurrencyPnl(1000, 1, c)).toBeNull();
        expect(historicalCost([fill({ fxRateToBase: null })], 10).costBase).toBeNull();
    });

    it('handles shorts and flips', () => {
        const c = historicalCost([fill({ side: 'SLD', shares: 10, price: 50 }), fill({ time: '2026-02-01', side: 'BOT', shares: 15, price: 40 })], 5);
        expect(c.quantity).toBe(5);
        expect(c.costLocal).toBe(200);
    });
});

describe('performance net of flows', () => {
    it('deposits are not gains', () => {
        expect(investmentGain(100_000, 160_000, [{ at: '2026-06-01', amountBase: 50_000 }])).toBe(10_000);
        expect(investmentGain(100_000, 90_000, [{ at: '2026-06-01', amountBase: -20_000 }])).toBe(10_000);
    });

    it('modified Dietz weights flows by time invested', () => {
        const r = modifiedDietz(100_000, 160_000, [{ at: '2026-07-02T00:00:00Z', amountBase: 50_000 }], '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z')!;
        // weight ~ 0.5: 10000 / (100000 + ~25000)
        expect(r).toBeCloseTo(10_000 / (100_000 + 50_000 * (183 / 365)), 3);
        expect(modifiedDietz(0, 0, [], '2026-01-01', '2026-01-01')).toBeNull();
    });
});

describe('sync planning', () => {
    it('fields IBKR cleared are removed on the next sync, not kept at their old value', () => {
        // e.g. whyHeld "child" disappears once the bracket's entry fills; a stale "child" would hide a real stop
        expect(clearedOrderFields({ whyHeld: null, lmtPrice: null, auxPrice: 95, parentId: undefined, ocaGroup: 'G' }))
            .toEqual(expect.arrayContaining(['whyHeld', 'lmtPrice', 'parentId']));
        expect(clearedOrderFields({ whyHeld: null, auxPrice: 95, ocaGroup: 'G' })).not.toContain('auxPrice');
        expect(clearedOrderFields({ whyHeld: null, auxPrice: 95, ocaGroup: 'G' })).not.toContain('ocaGroup');
    });

    it('skips duplicate and out-of-order snapshots', () => {
        expect(shouldApplySnapshot('2026-12-10T10:00:00Z', null)).toBe(true);
        expect(shouldApplySnapshot('2026-12-10T10:00:00Z', '2026-12-10T10:00:00Z')).toBe(false);
        expect(shouldApplySnapshot('2026-12-10T09:55:00Z', '2026-12-10T10:00:00Z')).toBe(false);
        expect(shouldApplySnapshot('2026-12-10T10:05:00Z', '2026-12-10T10:00:00Z')).toBe(true);
    });

    it('closes missing positions only from a complete snapshot of that account', () => {
        const snap = [{ key: 'A:1', quantity: 10 }, { key: 'A:3', quantity: 0 }];
        expect(planPositions('A', true, snap, ['A:1', 'A:2', 'A:3', 'B:9'])).toEqual({ upsert: ['A:1'], close: ['A:2', 'A:3'] });
        expect(planPositions('A', false, snap, ['A:1', 'A:2', 'A:3'])).toEqual({ upsert: ['A:1'], close: ['A:3'] });
        expect(planPositions('A', false, [], ['A:1'])).toEqual({ upsert: [], close: [] }); // failed fetch is not "empty"
    });

    it('deactivates vanished orders only from a complete order list', () => {
        expect(planOrders([1, 2, 2], true, [1, 3])).toEqual({ upsert: [1, 2], deactivate: [3] });
        expect(planOrders([], false, [1, 3])).toEqual({ upsert: [], deactivate: [] });
    });

    it('executions insert once', () => {
        expect(newExecutionIds(['a', 'b', 'b', 'c'], ['a'])).toEqual(['b', 'c']);
    });

    it('brokerage data goes stale after two missed intervals', () => {
        const now = new Date('2026-12-10T12:00:00Z');
        expect(brokerDataStatus(null, 5, now)).toBe('never');
        expect(brokerDataStatus('2026-12-10T11:55:00Z', 5, now)).toBe('fresh');
        expect(brokerDataStatus('2026-12-10T11:45:00Z', 5, now)).toBe('stale');
    });
});

const contract = (c: Partial<IbContract>): IbContract => ({
    conid: 1, secType: 'STK', symbol: 'AAPL', localSymbol: 'AAPL', exchange: 'SMART', primaryExchange: 'NASDAQ', currency: 'USD', multiplier: 1,
    expiry: null, strike: null, right: null, tradingClass: null, ...c,
});

describe('contract mapping', () => {
    it('US stock, ETF, international stock, option', () => {
        expect(instrumentFromContract(contract({}))).toMatchObject({ assetType: 'stock', symbol: 'AAPL', exchange: 'NASDAQ', dataSymbol: 'AAPL', ibkrConid: 1 });
        expect(instrumentFromContract(contract({ symbol: 'VTI', primaryExchange: 'ARCA', stockType: 'ETF' }))).toMatchObject({ assetType: 'etf', dataSymbol: 'VTI' });
        expect(instrumentFromContract(contract({ symbol: 'SAP', primaryExchange: 'IBIS', currency: 'EUR' }))).toMatchObject({ exchange: 'IBIS', dataSymbol: 'SAP.DE' });
        expect(instrumentFromContract(contract({ symbol: 'BRK B', localSymbol: 'BRK B' }))!.dataSymbol).toBe('BRK.B');
        expect(instrumentFromContract(contract({ secType: 'OPT', localSymbol: 'AAPL  270115C00250000', multiplier: 100, primaryExchange: null }))).toMatchObject({
            assetType: 'option', symbol: 'AAPL 270115C00250000', exchange: 'SMART', multiplier: 100, dataSymbol: null,
        });
        expect(instrumentFromContract(contract({ currency: null }))).toBeNull();
    });
});

describe('snapshot validation', () => {
    const valid = {
        schemaVersion: 1, snapshotId: 's1', takenAt: '2026-12-10T10:00:00Z', source: 'mock', environment: 'paper', readOnly: true,
        accounts: [{ accountId: 'DU1234567', baseCurrency: 'USD', summary: { netLiquidation: 1000 }, cash: [], fxRatesToBase: {}, positions: [], complete: { summary: true, positions: true } }],
        openOrders: [], completedOrders: [], ordersComplete: true, executions: [], executionsComplete: true, orderSources: {}, warnings: [], durationMs: 1,
    };
    it('accepts a well-formed snapshot', () => {
        expect(parseSnapshot(valid).ok).toBe(true);
    });
    it('rejects anything that is not read-only, versioned or numeric', () => {
        expect(parseSnapshot({ ...valid, readOnly: false }).ok).toBe(false);
        expect(parseSnapshot({ ...valid, schemaVersion: 2 }).ok).toBe(false);
        expect(parseSnapshot({ ...valid, accounts: [{ ...valid.accounts[0], accountId: 'bad id' }] }).ok).toBe(false);
        expect(parseSnapshot({ ...valid, accounts: [{ ...valid.accounts[0], summary: { netLiquidation: '1000' } }] }).ok).toBe(false);
        expect(parseSnapshot({ ...valid, executions: [{ contract: contract({}) }] }).ok).toBe(false);
        expect(parseSnapshot(null).ok).toBe(false);
    });
});


describe('reconciliation', () => {
    const side = (o: Partial<Parameters<typeof reconcileCandidates>[0]>) => ({ id: 'm', instrumentId: 'i1', conid: null, assetType: 'stock', symbol: 'AAPL', exchange: 'NASDAQ', currency: 'USD', quantity: 100, ...o });
    it('ranks exact, likely and weak matches and ignores others', () => {
        const m = reconcileCandidates(side({}), [
            side({ id: 'b3', instrumentId: 'x', exchange: 'NYSE' }),
            side({ id: 'b1', instrumentId: 'i1', quantity: 120 }),
            side({ id: 'b2', instrumentId: 'y' }),
            side({ id: 'b4', instrumentId: 'z', symbol: 'MSFT' }),
            side({ id: 'b5', instrumentId: 'w', currency: 'EUR' }),
        ]);
        expect(m.map((x) => [x.brokerId, x.confidence, x.quantityDiffers])).toEqual([['b1', 'exact', true], ['b2', 'likely', false], ['b3', 'weak', false]]);
    });
    it('opposite directions are only a weak match', () => {
        expect(reconcileCandidates(side({}), [side({ id: 'b', quantity: -100 })])[0].confidence).toBe('weak');
    });
    it('carries planned levels and notes only where the broker record has none', () => {
        expect(fieldsToCarry({ plannedStop: 90, plannedTarget: 150, notes: 'thesis' }, { plannedStop: 95, plannedTarget: null, notes: null })).toEqual({ plannedTarget: 150, notes: 'thesis' });
    });
});

describe('original trade risk', () => {
    const stops = [{ side: 'SELL' as const, initialTrigger: 90, firstSeenAt: '2026-01-01T10:05:00' }];
    it('uses the first stop seen after entry', () => {
        expect(originalRisk([fill({ time: '2026-01-01T10:00:00', shares: 100, price: 100 })], 100, stops)).toEqual({ risk: 1000, stop: 90, entryQty: 100 });
    });
    it('ignores an earlier holding period and adds placed after the stop', () => {
        const fills = [
            fill({ time: '2025-06-01', shares: 50, price: 70 }),
            fill({ time: '2025-07-01', side: 'SLD', shares: 50, price: 80 }),
            fill({ time: '2026-01-01T10:00:00', shares: 100, price: 100 }),
            fill({ time: '2026-02-01', shares: 50, price: 110 }),
        ];
        expect(originalRisk(fills, 150, stops)).toEqual({ risk: 1000, stop: 90, entryQty: 100 });
    });
    it('picks the stop that triggers first when several are first seen together', () => {
        const same = [{ side: 'SELL' as const, initialTrigger: 85, firstSeenAt: '2026-01-02' }, { side: 'SELL' as const, initialTrigger: 95, firstSeenAt: '2026-01-02' }];
        expect(originalRisk([fill({ time: '2026-01-01T10:00:00', shares: 10, price: 100 })], 10, same)?.stop).toBe(95);
    });
    it('is unknown with incomplete history or no stop', () => {
        expect(originalRisk([fill({ shares: 50 })], 100, stops)).toBeNull();
        expect(originalRisk([fill({ time: '2026-01-01T10:00:00', shares: 100 })], 100, [])).toBeNull();
    });
});
