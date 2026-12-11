// Applies IBKR data to the user's records. Server only. Idempotent: re-importing the same snapshot or Flex
// statement changes nothing. Only accounts the user has linked are imported. Fields the user owns (planned
// stop and target, notes, plans, theses) are never written here.

import type { Types } from 'mongoose';
import { connectToDatabase } from '@/database/mongoose';
import { brokerConnectionModel, type IBrokerConnection } from '@/database/models/broker-connection.model';
import { brokerOrderModel } from '@/database/models/broker-order.model';
import { cashTransactionModel } from '@/database/models/cash-transaction.model';
import { executionModel } from '@/database/models/execution.model';
import { fxRateModel } from '@/database/models/fx-rate.model';
import { instrumentModel } from '@/database/models/instrument.model';
import { portfolioAccountModel } from '@/database/models/portfolio-account.model';
import { portfolioSnapshotModel } from '@/database/models/portfolio-snapshot.model';
import { positionModel } from '@/database/models/position.model';
import { syncLogModel } from '@/database/models/sync-log.model';
import { instrumentFromContract } from '@/lib/ibkr/mapping';
import type { IbContract, IbOrder, IbSnapshot } from '@/lib/ibkr/snapshot';
import { clearedOrderFields, newExecutionIds, planOrders, planPositions, positionKey, shouldApplySnapshot } from '@/lib/ibkr/sync-plan';

type Db = Awaited<ReturnType<typeof connectToDatabase>>;

export async function getConnection(userId: string, db?: Db): Promise<IBrokerConnection | null> {
    return brokerConnectionModel(db ?? (await connectToDatabase())).findOne({ userId });
}

export async function logSync(userId: string, kind: 'snapshot' | 'flex' | 'reconcile' | 'config', ok: boolean, message: string, counts?: Record<string, number>) {
    try {
        await syncLogModel(await connectToDatabase()).create({ userId, kind, ok, message: message.slice(0, 1000), counts, at: new Date() });
    } catch (e) {
        console.error('sync log write failed', e);
    }
}

// Finds the user's instrument for an IBKR contract: by conid, then by identity (linking the conid to a
// manually created instrument), else creates one.
async function resolveInstrument(db: Db, userId: string, contract: IbContract, cache: Map<number, Types.ObjectId | null>): Promise<Types.ObjectId | null> {
    if (contract.conid !== null && cache.has(contract.conid)) return cache.get(contract.conid)!;
    const identity = instrumentFromContract(contract);
    if (!identity) return null;
    const Instrument = instrumentModel(db);
    let doc = contract.conid !== null ? await Instrument.findOne({ userId, ibkrConid: contract.conid }) : null;
    if (!doc) {
        doc = await Instrument.findOne({ userId, assetType: identity.assetType, symbol: identity.symbol, exchange: identity.exchange, currency: identity.currency });
        if (doc && !doc.ibkrConid && identity.ibkrConid !== null) {
            doc.ibkrConid = identity.ibkrConid;
            await doc.save();
        }
    }
    if (!doc) {
        doc = await Instrument.create({
            userId,
            assetType: identity.assetType,
            symbol: identity.symbol,
            exchange: identity.exchange,
            currency: identity.currency,
            name: identity.name,
            multiplier: identity.multiplier,
            ...(identity.dataSymbol ? { dataSymbol: identity.dataSymbol } : {}),
            ...(identity.ibkrConid !== null ? { ibkrConid: identity.ibkrConid } : {}),
            ...(identity.sector ? { sector: identity.sector } : {}),
        });
    } else {
        // Enrich, never overwrite what the user typed
        const set: Record<string, unknown> = {};
        if (!doc.name && identity.name) set.name = identity.name;
        if (!doc.sector && identity.sector) set.sector = identity.sector;
        if (!doc.dataSymbol && identity.dataSymbol) set.dataSymbol = identity.dataSymbol;
        if (Object.keys(set).length) await Instrument.updateOne({ _id: doc._id, userId }, { $set: set });
    }
    if (contract.conid !== null) cache.set(contract.conid, doc._id as Types.ObjectId);
    return doc._id as Types.ObjectId;
}

const clean = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

function orderDoc(o: IbOrder, userId: string, takenAt: Date, instrumentId: Types.ObjectId | null) {
    return clean({
        userId,
        accountId: o.account ?? '',
        permId: o.permId,
        orderId: o.orderId,
        clientId: o.clientId,
        parentId: o.parentId,
        instrumentId,
        conid: o.contract.conid,
        symbol: (o.contract.localSymbol || o.contract.symbol || '?').trim(),
        currency: o.contract.currency ?? '',
        multiplier: o.contract.multiplier,
        action: o.action ?? '',
        orderType: o.orderType ?? '',
        totalQuantity: o.totalQuantity,
        filled: o.filled,
        remaining: o.remaining,
        avgFillPrice: o.avgFillPrice,
        lmtPrice: o.lmtPrice,
        auxPrice: o.auxPrice,
        trailStopPrice: o.trailStopPrice,
        trailingPercent: o.trailingPercent,
        tif: o.tif,
        goodTillDate: o.goodTillDate,
        outsideRth: o.outsideRth,
        ocaGroup: o.ocaGroup,
        hasConditions: o.hasConditions,
        conditions: o.conditions,
        status: o.status ?? 'Unknown',
        whyHeld: o.whyHeld,
        active: o.active,
        lastSeenAt: takenAt,
        lastSnapshotAt: takenAt,
    });
}

export type ImportResult =
    | { ok: true; skipped: true; reason: string }
    | { ok: true; skipped: false; counts: Record<string, number>; warnings: string[] }
    | { ok: false; error: string };

export async function importSnapshot(userId: string, snap: IbSnapshot): Promise<ImportResult> {
    const db = await connectToDatabase();
    const Connection = brokerConnectionModel(db);
    const conn = await Connection.findOne({ userId });
    if (!conn || conn.accountIds.length === 0) return { ok: true, skipped: true, reason: 'no IBKR accounts linked' };
    if (!shouldApplySnapshot(snap.takenAt, conn.lastSnapshotAt?.toISOString())) return { ok: true, skipped: true, reason: 'snapshot already applied or older than the last one' };

    const takenAt = new Date(snap.takenAt);
    const linked = new Set(conn.accountIds);
    const accounts = snap.accounts.filter((a) => linked.has(a.accountId));
    const warnings = [...snap.warnings];
    const counts = { positions: 0, closed: 0, orders: 0, ordersClosed: 0, executions: 0 };
    const instCache = new Map<number, Types.ObjectId | null>();
    const Account = portfolioAccountModel(db);
    const Position = positionModel(db);

    for (const a of accounts) {
        const cash = a.cash.filter((c) => c.amount !== null).map((c) => ({ currency: c.currency, amount: c.amount as number }));
        const acct = await Account.findOneAndUpdate(
            { userId, type: 'ibkr', externalId: a.accountId },
            {
                $set: {
                    cash,
                    cashUpdatedAt: takenAt,
                    broker: clean({
                        ...a.summary,
                        baseCurrency: a.baseCurrency,
                        environment: snap.environment,
                        source: snap.source,
                        fxRatesToBase: a.fxRatesToBase,
                        asOf: takenAt,
                        snapshotId: snap.snapshotId,
                        complete: a.complete.summary && a.complete.positions,
                    }),
                },
                $setOnInsert: { userId, type: 'ibkr', externalId: a.accountId, name: `IBKR ${a.accountId}`, isDefault: false },
            },
            { upsert: true, new: true },
        );

        const snapKeys: { key: string; quantity: number }[] = [];
        for (const p of a.positions) {
            if (p.contract.conid === null || p.quantity === null) { warnings.push(`${a.accountId}: a position without contract id or quantity was skipped`); continue; }
            const key = positionKey(a.accountId, p.contract.conid);
            snapKeys.push({ key, quantity: p.quantity });
            if (p.quantity === 0) continue;
            if (p.avgCost === null) { warnings.push(`${p.contract.symbol}: IBKR reported no average cost; position not updated`); continue; }
            const instrumentId = await resolveInstrument(db, userId, p.contract, instCache);
            if (!instrumentId) { warnings.push(`${p.contract.symbol}: could not identify the instrument (currency missing?)`); continue; }
            await Position.updateOne(
                { userId, source: 'ibkr', externalId: key },
                {
                    $set: {
                        accountId: acct!._id,
                        instrumentId,
                        status: 'open',
                        quantity: p.quantity,
                        avgCost: p.avgCost,
                        fees: 0,
                        broker: clean({ accountId: a.accountId, conid: p.contract.conid, marketPrice: p.marketPrice, marketValue: p.marketValue, unrealizedPnl: p.unrealizedPnl, realizedPnl: p.realizedPnl, asOf: takenAt, snapshotId: snap.snapshotId, source: snap.source }),
                    },
                    $unset: { closedAt: 1, exitPrice: 1 },
                    $setOnInsert: { userId, source: 'ibkr', externalId: key, openedAt: takenAt },
                },
                { upsert: true, runValidators: true },
            );
            counts.positions++;
        }

        const openInDb = (await Position.find({ userId, source: 'ibkr', status: 'open' }, { externalId: 1 }).lean()).map((p) => p.externalId!).filter(Boolean);
        const plan = planPositions(a.accountId, a.complete.positions, snapKeys, openInDb);
        if (plan.close.length) {
            const res = await Position.updateMany({ userId, source: 'ibkr', externalId: { $in: plan.close }, status: 'open' }, { $set: { status: 'closed', closedAt: takenAt } });
            counts.closed += res.modifiedCount;
        }
        if (!a.complete.positions) warnings.push(`${a.accountId}: position list incomplete; no positions were closed`);

        await portfolioSnapshotModel(db).updateOne(
            { userId, accountId: a.accountId, bucket: snap.takenAt.slice(0, 13) },
            {
                $set: clean({
                    takenAt, snapshotId: snap.snapshotId, source: snap.source, baseCurrency: a.baseCurrency,
                    netLiquidation: a.summary.netLiquidation, totalCash: a.summary.totalCash, grossPositionValue: a.summary.grossPositionValue,
                    unrealizedPnl: a.summary.unrealizedPnl, realizedPnl: a.summary.realizedPnl,
                    positions: a.positions.filter((p) => p.contract.conid !== null && p.quantity).map((p) => clean({
                        conid: p.contract.conid, symbol: (p.contract.localSymbol || p.contract.symbol || '').trim(), quantity: p.quantity,
                        avgCost: p.avgCost, marketPrice: p.marketPrice, marketValue: p.marketValue, currency: p.contract.currency ?? '',
                    })),
                }),
            },
            { upsert: true },
        );

        if (a.baseCurrency) {
            const date = snap.takenAt.slice(0, 10);
            for (const [cur, rate] of Object.entries(a.fxRatesToBase)) {
                if (cur === a.baseCurrency || !(rate > 0)) continue;
                await fxRateModel(db).updateOne({ userId, source: 'ibkr-account', date, from: cur, to: a.baseCurrency }, { $set: { rate } }, { upsert: true });
            }
        }
    }

    // ---- Orders ----
    const Order = brokerOrderModel(db);
    const mineOrders = [...snap.openOrders, ...snap.completedOrders.map((o) => ({ ...o, active: false }))]
        .filter((o) => o.account && linked.has(o.account));
    const withPerm = mineOrders.filter((o) => o.permId);
    if (withPerm.length < mineOrders.length) warnings.push(`${mineOrders.length - withPerm.length} order(s) without a permanent id were skipped`);
    const activeInDb = (await Order.find({ userId, active: true }, { permId: 1 }).lean()).map((o) => o.permId);
    const orderPlan = planOrders(snap.openOrders.filter((o) => o.permId && o.account && linked.has(o.account)).map((o) => o.permId!), snap.ordersComplete, activeInDb);
    for (const o of withPerm) {
        const existing = await Order.findOne({ userId, permId: o.permId }, { lastSnapshotAt: 1, status: 1, filled: 1 }).lean();
        if (existing && existing.lastSnapshotAt >= takenAt) continue; // a newer update is already stored
        const instrumentId = await resolveInstrument(db, userId, o.contract, instCache);
        const doc = orderDoc(o, userId, takenAt, instrumentId);
        const statusChanged = !existing || existing.status !== doc.status || existing.filled !== doc.filled;
        await Order.updateOne(
            { userId, permId: o.permId },
            {
                $set: { ...doc, ...(o.active ? {} : { inactiveSince: takenAt }) },
                $setOnInsert: clean({ firstSeenAt: takenAt, initialTrigger: o.trailStopPrice ?? o.auxPrice }),
                ...(statusChanged ? { $push: { statusHistory: { $each: [clean({ status: doc.status, at: takenAt, filled: o.filled })], $slice: -50 } } } : {}),
                ...(() => {
                    // Broker fields IBKR has cleared since the last sync (e.g. whyHeld "child" once the parent fills)
                    // must be removed, not left at their old value: `clean` drops nulls from $set.
                    const unset = Object.fromEntries(clearedOrderFields(o).map((k) => [k, 1 as const]));
                    if (o.active) unset.inactiveSince = 1;
                    return Object.keys(unset).length ? { $unset: unset } : {};
                })(),
            },
            { upsert: true },
        );
        counts.orders++;
    }
    if (orderPlan.deactivate.length) {
        const res = await Order.updateMany(
            { userId, permId: { $in: orderPlan.deactivate }, active: true, lastSnapshotAt: { $lt: takenAt } },
            { $set: { active: false, inactiveSince: takenAt, status: 'NoLongerOpen' }, $push: { statusHistory: { status: 'NoLongerOpen', at: takenAt } } },
        );
        counts.ordersClosed = res.modifiedCount;
    }
    if (!snap.ordersComplete) warnings.push('Open-order list incomplete: no orders were marked as closed');

    // ---- Executions ----
    const Exec = executionModel(db);
    const mineExec = snap.executions.filter((e) => e.account && linked.has(e.account) && e.execId);
    const existingIds = (await Exec.find({ userId, execId: { $in: mineExec.map((e) => e.execId!) } }, { execId: 1 }).lean()).map((e) => e.execId);
    const fresh = new Set(newExecutionIds(mineExec.map((e) => e.execId!), existingIds));
    for (const e of mineExec) {
        if (e.shares === null || e.price === null || !e.time || (e.side !== 'BOT' && e.side !== 'SLD')) continue;
        const instrumentId = await resolveInstrument(db, userId, e.contract, instCache);
        if (fresh.has(e.execId!)) {
            await Exec.updateOne(
                { userId, execId: e.execId },
                {
                    $setOnInsert: clean({
                        userId, accountId: e.account, execId: e.execId, permId: e.permId, instrumentId, conid: e.contract.conid,
                        symbol: (e.contract.localSymbol || e.contract.symbol || '?').trim(), currency: e.contract.currency ?? '', multiplier: e.contract.multiplier,
                        side: e.side, shares: e.shares, price: e.price, time: new Date(e.time), exchange: e.exchange,
                        commission: e.commission, commissionCurrency: e.commissionCurrency, realizedPnl: e.realizedPnl,
                    }),
                    $addToSet: { sources: 'api' },
                },
                { upsert: true },
            );
            counts.executions++;
        } else if (e.commission !== null) {
            // Commission reports can arrive after the fill: fill it in if it was missing
            await Exec.updateOne({ userId, execId: e.execId, commission: { $exists: false } }, { $set: clean({ commission: e.commission, commissionCurrency: e.commissionCurrency, realizedPnl: e.realizedPnl }) });
        }
    }

    await Connection.updateOne(
        { userId },
        {
            $set: {
                lastSnapshotId: snap.snapshotId,
                lastSnapshotAt: takenAt,
                lastSuccessAt: new Date(),
                lastAttemptAt: new Date(),
                environment: snap.environment,
                source: snap.source,
                warnings: warnings.slice(0, 20),
            },
            $unset: { lastError: 1 },
        },
    );
    await logSync(userId, 'snapshot', true, `Imported ${snap.source === 'mock' ? 'MOCK ' : ''}snapshot ${snap.snapshotId.slice(0, 8)}${warnings.length ? ` with ${warnings.length} warning(s)` : ''}`, counts);
    return { ok: true, skipped: false, counts, warnings };
}

export async function recordSyncFailure(userId: string, error: string) {
    const db = await connectToDatabase();
    await brokerConnectionModel(db).updateOne({ userId }, { $set: { lastAttemptAt: new Date(), lastError: error.slice(0, 500) } });
    await logSync(userId, 'snapshot', false, error);
}

// ---- Flex ----

export type FlexData = {
    statements: { account: string; fromDate: string; toDate: string }[];
    trades: {
        execId: string; account: string; conid: number | null; symbol: string | null; currency: string | null; multiplier: number;
        side: 'BOT' | 'SLD'; shares: number; price: number | null; time: string | null; commission: number | null; commissionCurrency: string | null;
        fxRateToBase: number | null; realizedPnl: number | null; permId: number | null; assetCategory: string | null; listingExchange: string | null;
    }[];
    cashTransactions: {
        transactionId: string; account: string; kind: string; type: string | null; amount: number | null; currency: string | null;
        fxRateToBase: number | null; time: string | null; description: string | null; conid: number | null; symbol: string | null;
    }[];
    conversionRates: { date: string | null; from: string; to: string; rate: number }[];
};

export async function importFlex(userId: string, data: FlexData): Promise<{ ok: true; counts: Record<string, number> } | { ok: false; error: string }> {
    const db = await connectToDatabase();
    const conn = await brokerConnectionModel(db).findOne({ userId });
    if (!conn || conn.accountIds.length === 0) return { ok: false, error: 'Link your IBKR accounts first' };
    const linked = new Set(conn.accountIds);
    const counts = { tradesNew: 0, tradesUpdated: 0, cash: 0, fxRates: 0, skipped: 0 };
    const Exec = executionModel(db);

    for (const t of data.trades) {
        if (!linked.has(t.account) || t.price === null || !t.time) { counts.skipped++; continue; }
        // Insert once; an existing record (from the API) is only enriched where Flex adds something new
        const ins = await Exec.updateOne(
            { userId, execId: t.execId },
            {
                $setOnInsert: clean({
                    userId, accountId: t.account, execId: t.execId, permId: t.permId, conid: t.conid, symbol: t.symbol ?? '?',
                    currency: t.currency ?? '', multiplier: t.multiplier, side: t.side, shares: t.shares, price: t.price, time: new Date(t.time),
                    commission: t.commission === null ? null : Math.abs(t.commission), commissionCurrency: t.commissionCurrency,
                    fxRateToBase: t.fxRateToBase, realizedPnl: t.realizedPnl !== null && t.realizedPnl !== 0 ? t.realizedPnl : null, sources: ['flex'],
                }),
            },
            { upsert: true },
        );
        if (ins.upsertedCount) { counts.tradesNew++; continue; }
        const enrich = clean({ fxRateToBase: t.fxRateToBase, ...(t.realizedPnl !== null && t.realizedPnl !== 0 ? { realizedPnl: t.realizedPnl } : {}) });
        const res = await Exec.updateOne(
            { userId, execId: t.execId, sources: { $ne: 'flex' } },
            { $set: enrich, $addToSet: { sources: 'flex' } },
        );
        if (res.modifiedCount) counts.tradesUpdated++;
    }
    const Cash = cashTransactionModel(db);
    for (const c of data.cashTransactions) {
        if (!linked.has(c.account) || c.amount === null || !c.currency || !c.time) { counts.skipped++; continue; }
        const res = await Cash.updateOne(
            { userId, transactionId: c.transactionId },
            { $setOnInsert: clean({ userId, accountId: c.account, transactionId: c.transactionId, kind: c.kind, type: c.type, amount: c.amount, currency: c.currency, fxRateToBase: c.fxRateToBase, time: new Date(c.time), description: c.description, conid: c.conid, symbol: c.symbol }) },
            { upsert: true },
        );
        if (res.upsertedCount) counts.cash++;
    }
    const Fx = fxRateModel(db);
    for (const r of data.conversionRates) {
        if (!r.date || !/^[A-Z]{3}$/.test(r.from) || !/^[A-Z]{3}$/.test(r.to)) continue;
        const res = await Fx.updateOne({ userId, source: 'ibkr-flex', date: r.date.slice(0, 10), from: r.from, to: r.to }, { $set: { rate: r.rate } }, { upsert: true });
        if (res.upsertedCount) counts.fxRates++;
    }
    const range = data.statements.map((s) => `${s.fromDate}–${s.toDate}`).join(', ');
    await brokerConnectionModel(db).updateOne({ userId }, { $set: { lastFlexImportAt: new Date(), lastFlexRange: range } });
    await logSync(userId, 'flex', true, `Flex import ${range}: ${counts.tradesNew} new trades, ${counts.tradesUpdated} enriched, ${counts.cash} cash transactions`, counts);
    return { ok: true, counts };
}
