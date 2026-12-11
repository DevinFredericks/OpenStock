// Brokerage view for the Command Center, Portfolio, Risk and Settings pages. Server only. Reads what the last
// successful sync stored, so pages keep working while IBKR or the service is down; freshness is reported, never
// hidden. Every query is scoped to the userId the caller took from the session.

import { connectToDatabase } from '@/database/mongoose';
import { brokerConnectionModel } from '@/database/models/broker-connection.model';
import { brokerOrderModel } from '@/database/models/broker-order.model';
import { cashTransactionModel } from '@/database/models/cash-transaction.model';
import { executionModel } from '@/database/models/execution.model';
import { instrumentModel } from '@/database/models/instrument.model';
import { portfolioAccountModel } from '@/database/models/portfolio-account.model';
import { portfolioSnapshotModel } from '@/database/models/portfolio-snapshot.model';
import { positionModel } from '@/database/models/position.model';
import { reconcileCandidates } from '@/lib/ibkr/reconcile';
import { syncLogModel } from '@/database/models/sync-log.model';
import { getCompanyProfile, getUpcomingEarnings } from '@/lib/actions/finnhub.actions';
import { callService, ibkrServiceConfigured, type ServiceHealth } from '@/lib/ibkr/client.server';
import { stopCoverage, type Coverage } from '@/lib/ibkr/coverage';
import { baseCurrencyPnl, historicalCost, investmentGain, modifiedDietz, originalRisk, type Fill } from '@/lib/ibkr/history';
import { committedCapital, orderRole, type CommittedCapital, type OrderRole, type PendingOrder } from '@/lib/ibkr/orders';
import { brokerDataStatus } from '@/lib/ibkr/sync-plan';
import { allocation, convert, type AllocationSlice } from '@/lib/terminal/calc';
import type { PortfolioView, PositionRow } from '@/lib/terminal/portfolio.server';

const iso = (d?: Date | null) => (d ? new Date(d).toISOString() : null);
const num = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

// ---- Connection status ----

export type BrokerStatus = {
    serviceConfigured: boolean;
    linkedAccounts: string[];
    environment: 'paper' | 'live' | 'unknown';
    source: 'ibkr' | 'mock';
    lastSuccessAt: string | null;
    lastAttemptAt: string | null;
    lastError: string | null;
    lastFlexImportAt: string | null;
    lastFlexRange: string | null;
    dataStatus: 'fresh' | 'stale' | 'never';
    intervalMinutes: number;
    warnings: string[];
    service: ServiceHealth | null; // null = not reachable (or not probed)
    serviceError: string | null;
};

export async function getBrokerStatus(userId: string, probe = true, now = new Date()): Promise<BrokerStatus> {
    const db = await connectToDatabase();
    const [conn, health] = await Promise.all([
        brokerConnectionModel(db).findOne({ userId }).lean(),
        probe && ibkrServiceConfigured() ? callService<ServiceHealth>('/health', { timeoutMs: 1500 }) : Promise.resolve(null),
    ]);
    const service = health?.ok ? health.data : null;
    const intervalMinutes = service?.settings.sync_interval_minutes ?? 5;
    const lastSuccessAt = iso(conn?.lastSuccessAt);
    return {
        serviceConfigured: ibkrServiceConfigured(),
        linkedAccounts: conn?.accountIds ?? [],
        environment: conn?.environment ?? 'unknown',
        source: conn?.source ?? 'ibkr',
        lastSuccessAt,
        lastAttemptAt: iso(conn?.lastAttemptAt),
        lastError: conn?.lastError ?? null,
        lastFlexImportAt: iso(conn?.lastFlexImportAt),
        lastFlexRange: conn?.lastFlexRange ?? null,
        // Data older than two missed syncs is stale; with auto-sync off, staleness is judged against a 5 minute cadence too.
        dataStatus: brokerDataStatus(lastSuccessAt, intervalMinutes, now),
        intervalMinutes,
        warnings: conn?.warnings ?? [],
        service,
        serviceError: health && !health.ok ? health.error : null,
    };
}

// ---- Orders and coverage ----

export type OrderRow = {
    id: string;
    permId: number;
    accountId: string;
    conid: number | null;
    symbol: string;
    currency: string;
    multiplier: number;
    positionId: string | null;
    action: string;
    orderType: string;
    role: OrderRole;
    totalQuantity: number | null;
    filled: number | null;
    remaining: number | null;
    lmtPrice: number | null;
    auxPrice: number | null;
    trailStopPrice: number | null;
    trailingPercent: number | null;
    tif: string | null;
    goodTillDate: string | null;
    ocaGroup: string | null;
    hasConditions: boolean;
    conditions: string | null;
    parentId: number | null;
    clientId: number | null;
    status: string;
    whyHeld: string | null;
    lastSeenAt: string;
    price: number | null; // current price of the instrument, for distance
    distance: number | null; // trigger or limit vs price, as a fraction of price (signed: + above)
};

export type CoverageRow = {
    coverage: Coverage;
    riskToStopBase: number | null;
    pnlAtStopBase: number | null;
    unprotectedValueBase: number | null;
    original: { risk: number; stop: number; entryQty: number } | null;
    historicalFx: { total: number; priceEffect: number; fxEffect: number } | null; // base currency, trade-date FX
    historicalFxNote: string | null;
};

export type BrokerTotals = {
    netLiquidationBase: number | null;
    brokerCashBase: number | null;
    settledCashBase: number | null;
    buyingPowerBase: number | null;
    brokerUnrealizedBase: number | null;
    brokerRealizedTodayBase: number | null;
    committed: CommittedCapital;
    uncommittedCashBase: number; // all cash (manual + broker) minus pending purchases; margin never added
    remainingRiskBase: number; // loss to the broker stops, from current prices
    unprotectedValueBase: number; // market value with no broker stop
    proposedRiskBase: number; // risk to your planned stops on the unprotected part (not orders)
    protection: { full: number; partial: number; none: number };
    missingFx: string[];
};

export type PerformanceView = {
    currency: string;
    from: string;
    to: string;
    startValue: number;
    endValue: number;
    netFlows: number;
    gain: number;
    returnPct: number | null;
    flowsImported: boolean;
};

export type CashFlowSummary = { currency: string; deposits: number; withdrawals: number; dividends: number; withholdingTax: number; interest: number; fees: number; missingFx: number };

export type BrokerView = {
    status: BrokerStatus;
    orders: OrderRow[];
    coverage: Record<string, CoverageRow>;
    totals: BrokerTotals;
    accounts: { accountId: string; name: string; baseCurrency: string | null; asOf: string | null; complete: boolean; environment: string; source: string; summary: Record<string, number | null> }[];
    earnings: Record<string, string> | null; // positionId -> YYYY-MM-DD; null = earnings data unavailable
    bySector: AllocationSlice[];
    realizedFromExecutions: { base: number | null; count: number; missingFx: number };
    performance: PerformanceView | null;
    flows: CashFlowSummary | null;
    recentExecutions: { execId: string; symbol: string; side: string; shares: number; price: number; currency: string; time: string; commission: number | null; sources: string[] }[];
};

const EMPTY_COMMITTED: CommittedCapital = { committedBase: 0, conditionalBase: 0, unknown: [], items: [] };

export async function loadBrokerView(userId: string, portfolio: PortfolioView, now = new Date(), opts: { probe?: boolean } = {}): Promise<BrokerView> {
    const db = await connectToDatabase();
    const status = await getBrokerStatus(userId, opts.probe ?? true, now);
    const base = portfolio.settings.baseCurrency;
    const rateOf = (cur: string) => (cur === base ? 1 : portfolio.fx[cur]?.rate ?? null);
    const missingFx = new Set<string>();
    const toBase = (v: number | null, cur: string | null | undefined) => {
        if (v === null || !cur) return null;
        const r = rateOf(cur);
        if (r === null) missingFx.add(cur);
        return convert(v, r);
    };

    const linked = status.linkedAccounts;
    const open = portfolio.open;
    const brokerRows = open.filter((r) => r.broker);
    const byConid = new Map<number, PositionRow[]>();
    for (const r of brokerRows) byConid.set(r.broker!.conid, [...(byConid.get(r.broker!.conid) ?? []), r]);

    // ---- Accounts ----
    const accountDocs = portfolio.accounts.filter((a) => a.type === 'ibkr');
    const fullAccounts = accountDocs.length
        ? await portfolioAccountModel(db).find({ userId, _id: { $in: accountDocs.map((a) => a.id) } }).lean()
        : [];
    type BrokerSummary = { baseCurrency?: string; asOf?: Date; complete?: boolean; environment?: string; source?: string } & Record<string, unknown>;
    const accounts = fullAccounts.map((a) => {
        const b = (a.broker ?? {}) as BrokerSummary;
        const summary: Record<string, number | null> = {};
        for (const k of ['netLiquidation', 'totalCash', 'settledCash', 'buyingPower', 'availableFunds', 'excessLiquidity', 'grossPositionValue', 'unrealizedPnl', 'realizedPnl', 'initMarginReq', 'maintMarginReq']) {
            summary[k] = num(b[k] as number | undefined);
        }
        return { accountId: a.externalId ?? '', name: a.name, baseCurrency: b.baseCurrency ?? null, asOf: iso(b.asOf), complete: b.complete !== false, environment: b.environment ?? 'unknown', source: b.source ?? 'ibkr', summary };
    });
    // Sum one summary field across accounts in the user's base currency; null if any account lacks it or its FX
    const sumBase = (k: string) => {
        if (!accounts.length) return null;
        let total = 0;
        for (const a of accounts) {
            const v = toBase(a.summary[k], a.baseCurrency);
            if (v === null) return null;
            total += v;
        }
        return total;
    };

    // ---- Orders ----
    const orderDocs = linked.length ? await brokerOrderModel(db).find({ userId, active: true, accountId: { $in: linked } }).sort({ symbol: 1, permId: 1 }).lean() : [];
    const priceByConid = new Map<number, number | null>();
    const qtyByConid = new Map<number, number>();
    for (const [conid, rows] of byConid) {
        priceByConid.set(conid, rows[0].price.price);
        qtyByConid.set(conid, rows.reduce((s, r) => s + r.quantity, 0));
    }
    const orders: OrderRow[] = orderDocs.map((o) => {
        const px = o.conid !== undefined ? priceByConid.get(o.conid) ?? null : null;
        const level = num(o.trailStopPrice) ?? num(o.auxPrice) ?? num(o.lmtPrice);
        const posRows = o.conid !== undefined ? byConid.get(o.conid) : undefined;
        return {
            id: String(o._id),
            permId: o.permId,
            accountId: o.accountId,
            conid: o.conid ?? null,
            symbol: o.symbol,
            currency: o.currency,
            multiplier: o.multiplier ?? 1,
            positionId: posRows?.find((r) => r.broker!.accountId === o.accountId)?.id ?? null,
            action: o.action,
            orderType: o.orderType,
            role: orderRole(o, o.conid !== undefined ? qtyByConid.get(o.conid) ?? 0 : 0),
            totalQuantity: num(o.totalQuantity),
            filled: num(o.filled),
            remaining: num(o.remaining),
            lmtPrice: num(o.lmtPrice),
            auxPrice: num(o.auxPrice),
            trailStopPrice: num(o.trailStopPrice),
            trailingPercent: num(o.trailingPercent),
            tif: o.tif ?? null,
            goodTillDate: o.goodTillDate ?? null,
            ocaGroup: o.ocaGroup ?? null,
            hasConditions: !!o.hasConditions,
            conditions: o.conditions ?? null,
            parentId: num(o.parentId),
            clientId: num(o.clientId),
            status: o.status,
            whyHeld: o.whyHeld ?? null,
            lastSeenAt: iso(o.lastSeenAt)!,
            price: px,
            distance: px && level !== null ? (level - px) / px : null,
        };
    });
    const asCoverage = (o: OrderRow) => ({
        permId: o.permId, orderId: null as number | null, clientId: o.clientId, parentId: o.parentId, action: o.action, orderType: o.orderType,
        totalQuantity: o.totalQuantity, filled: o.filled, remaining: o.remaining, lmtPrice: o.lmtPrice, auxPrice: o.auxPrice,
        trailStopPrice: o.trailStopPrice, trailingPercent: o.trailingPercent, ocaGroup: o.ocaGroup, hasConditions: o.hasConditions, active: true, whyHeld: o.whyHeld,
    });
    // Bracket parents are matched by orderId + clientId, so keep those on the coverage inputs
    const orderIdOf = new Map(orderDocs.map((o) => [o.permId, num(o.orderId)]));
    const allCoverageOrders = orders.map((o) => ({ ...asCoverage(o), orderId: orderIdOf.get(o.permId) ?? null }));

    // ---- Executions, for original risk, historical FX and realized P&L ----
    const conids = [...byConid.keys()];
    const execs = linked.length ? await executionModel(db).find({ userId, accountId: { $in: linked } }).sort({ time: 1 }).lean() : [];
    const fillsByKey = new Map<string, Fill[]>();
    for (const e of execs) {
        if (e.conid === undefined || !conids.includes(e.conid)) continue;
        const key = `${e.accountId}:${e.conid}`;
        fillsByKey.set(key, [...(fillsByKey.get(key) ?? []), { time: new Date(e.time).toISOString(), side: e.side, shares: e.shares, price: e.price, multiplier: e.multiplier ?? 1, commission: num(e.commission), fxRateToBase: num(e.fxRateToBase) }]);
    }
    const stopHistory = linked.length && conids.length
        ? await brokerOrderModel(db).find({ userId, conid: { $in: conids }, orderType: { $in: ['STP', 'STP LMT', 'TRAIL', 'TRAIL LIMIT'] }, initialTrigger: { $exists: true } }, { conid: 1, accountId: 1, action: 1, initialTrigger: 1, firstSeenAt: 1 }).lean()
        : [];

    // ---- Coverage per broker position ----
    const coverage: Record<string, CoverageRow> = {};
    const protection = { full: 0, partial: 0, none: 0 };
    let remainingRiskBase = 0;
    let unprotectedValueBase = 0;
    let proposedRiskBase = 0;
    for (const r of brokerRows) {
        const conid = r.broker!.conid;
        const mine = orders.filter((o) => o.accountId === r.broker!.accountId && o.conid === conid);
        const c = stopCoverage(
            { quantity: r.quantity, avgCost: r.avgCost, multiplier: r.instrument.multiplier, price: r.price.price, plannedStop: r.plannedStop },
            mine.map((o) => ({ ...asCoverage(o), orderId: orderIdOf.get(o.permId) ?? null })),
            allCoverageOrders,
        );
        protection[c.status]++;
        const cur = r.instrument.currency;
        const row: CoverageRow = {
            coverage: c,
            riskToStopBase: toBase(c.riskToStop, cur),
            pnlAtStopBase: toBase(c.pnlAtStop, cur),
            unprotectedValueBase: toBase(c.unprotectedValue, cur),
            original: null,
            historicalFx: null,
            historicalFxNote: null,
        };
        remainingRiskBase += row.riskToStopBase ?? 0;
        unprotectedValueBase += Math.abs(row.unprotectedValueBase ?? 0);
        proposedRiskBase += toBase(c.proposedRiskOnUnprotected, cur) ?? 0;

        const fills = fillsByKey.get(`${r.broker!.accountId}:${conid}`) ?? [];
        const stops = stopHistory
            .filter((s) => s.conid === conid && s.accountId === r.broker!.accountId && (s.action === 'BUY' || s.action === 'SELL'))
            .map((s) => ({ side: s.action as 'BUY' | 'SELL', initialTrigger: s.initialTrigger!, firstSeenAt: new Date(s.firstSeenAt).toISOString() }));
        row.original = fills.length ? originalRisk(fills, r.quantity, stops) : null;

        // Base-currency P&L with each lot at its own trade-date FX (Phase 1 used today's rate for everything)
        const acct = accounts.find((a) => a.accountId === r.broker!.accountId);
        if (cur !== acct?.baseCurrency && fills.length) {
            const hc = historicalCost(fills, r.quantity);
            // today's rate from the position currency to the account base, via the user's base
            const rc = rateOf(cur);
            const ra = acct?.baseCurrency ? rateOf(acct.baseCurrency) : null;
            const rateNow = rc !== null && ra ? rc / ra : null;
            row.historicalFx = r.local.marketValue !== null && rateNow !== null ? baseCurrencyPnl(r.local.marketValue, rateNow, hc) : null;
            row.historicalFxNote = row.historicalFx ? `in ${acct?.baseCurrency}, lots at trade-date FX` : hc.reason ?? 'no current FX rate';
        } else if (cur !== acct?.baseCurrency) {
            row.historicalFxNote = 'No trade history imported: run a Flex import for trade-date FX';
        }
        coverage[r.id] = row;
    }

    // ---- Committed capital ----
    const pending: PendingOrder[] = orders.map((o) => ({
        ...asCoverage(o),
        orderId: orderIdOf.get(o.permId) ?? null,
        conid: o.conid,
        currency: o.currency,
        multiplier: o.multiplier,
        symbol: o.symbol,
    }));
    const committed = pending.length ? committedCapital(pending, qtyByConid, priceByConid, (c) => rateOf(c)) : EMPTY_COMMITTED;
    for (const u of committed.unknown) if (u.reason?.includes('exchange rate')) missingFx.add(u.currency);

    // ---- Realized P&L from executions (base currency at trade-date FX where known) ----
    let realizedBase: number | null = 0;
    let realizedMissing = 0;
    let realizedCount = 0;
    for (const e of execs) {
        if (num(e.realizedPnl) === null || e.realizedPnl === 0) continue;
        realizedCount++;
        const acct = accounts.find((a) => a.accountId === e.accountId);
        // fxRateToBase converts to the IBKR account base; then to the user's base at today's rate
        const inAcctBase = num(e.fxRateToBase) !== null ? e.realizedPnl! * e.fxRateToBase! : e.currency === acct?.baseCurrency ? e.realizedPnl! : null;
        const v = inAcctBase !== null ? toBase(inAcctBase, acct?.baseCurrency) : null;
        if (v === null) realizedMissing++;
        else realizedBase! += v;
    }
    if (realizedCount === 0) realizedBase = null;

    // ---- Earnings (US listings via Finnhub; others unknown) ----
    const symbols = [...new Set(open.filter((r) => r.instrument.assetType === 'stock' && r.instrument.dataSymbol).map((r) => r.instrument.dataSymbol!))];
    const earningsBySymbol = await getUpcomingEarnings(symbols).catch(() => null);
    const earnings = earningsBySymbol === null ? null : Object.fromEntries(open.flatMap((r) => {
        const d = r.instrument.dataSymbol ? earningsBySymbol[r.instrument.dataSymbol.toUpperCase()] : undefined;
        return d ? [[r.id, d]] : [];
    }));

    // ---- Sector: IBKR industry, else Finnhub's (stored on the instrument once found) ----
    const needSector = open.filter((r) => !r.instrument.sector && r.instrument.dataSymbol && (r.instrument.assetType === 'stock')).slice(0, 10);
    if (needSector.length) {
        const Instrument = instrumentModel(db);
        await Promise.all(needSector.map(async (r) => {
            const p = await getCompanyProfile(r.instrument.dataSymbol!).catch(() => null);
            const industry = (p as { finnhubIndustry?: string } | null)?.finnhubIndustry;
            if (industry) {
                r.instrument.sector = industry;
                await Instrument.updateOne({ _id: r.instrument.id, userId }, { $set: { sector: industry } });
            }
        }));
    }
    const bySector = allocation(open.filter((r) => r.base.marketValue !== null).map((r) => ({
        key: r.instrument.sector ?? (r.instrument.assetType === 'etf' ? 'ETF (not classified)' : 'Unclassified'),
        value: r.base.marketValue!,
    })));

    // ---- Performance net of deposits/withdrawals (first linked account with history) ----
    let performance: PerformanceView | null = null;
    let flows: CashFlowSummary | null = null;
    const primary = accounts[0];
    if (primary?.baseCurrency) {
        const Snap = portfolioSnapshotModel(db);
        const [first, last] = await Promise.all([
            Snap.findOne({ userId, accountId: primary.accountId, netLiquidation: { $exists: true } }).sort({ takenAt: 1 }).lean(),
            Snap.findOne({ userId, accountId: primary.accountId, netLiquidation: { $exists: true } }).sort({ takenAt: -1 }).lean(),
        ]);
        const txs = await cashTransactionModel(db).find({ userId, accountId: primary.accountId }).lean();
        const inBase = (t: { amount: number; currency: string; fxRateToBase?: number }) => (t.currency === primary.baseCurrency ? t.amount : num(t.fxRateToBase) !== null ? t.amount * t.fxRateToBase! : null);
        if (txs.length) {
            flows = { currency: primary.baseCurrency, deposits: 0, withdrawals: 0, dividends: 0, withholdingTax: 0, interest: 0, fees: 0, missingFx: 0 };
            for (const t of txs) {
                const v = inBase(t);
                if (v === null) { flows.missingFx++; continue; }
                if (t.kind === 'deposit') flows.deposits += v;
                else if (t.kind === 'withdrawal') flows.withdrawals += v;
                else if (t.kind === 'dividend') flows.dividends += v;
                else if (t.kind === 'withholding_tax') flows.withholdingTax += v;
                else if (t.kind === 'interest') flows.interest += v;
                else if (t.kind === 'fee') flows.fees += v;
            }
        }
        if (first && last && last.takenAt > first.takenAt) {
            const f = iso(first.takenAt)!;
            const l = iso(last.takenAt)!;
            const periodFlows = txs
                .filter((t) => (t.kind === 'deposit' || t.kind === 'withdrawal') && t.time > first.takenAt && t.time <= last.takenAt)
                .flatMap((t) => { const v = inBase(t); return v === null ? [] : [{ at: iso(t.time)!, amountBase: v }]; });
            performance = {
                currency: primary.baseCurrency,
                from: f,
                to: l,
                startValue: first.netLiquidation!,
                endValue: last.netLiquidation!,
                netFlows: periodFlows.reduce((s, x) => s + x.amountBase, 0),
                gain: investmentGain(first.netLiquidation!, last.netLiquidation!, periodFlows),
                returnPct: modifiedDietz(first.netLiquidation!, last.netLiquidation!, periodFlows, f, l),
                flowsImported: !!status.lastFlexImportAt,
            };
        }
    }

    const recent = linked.length ? await executionModel(db).find({ userId, accountId: { $in: linked } }).sort({ time: -1 }).limit(25).lean() : [];
    const cashBase = portfolio.summary.cashBase;

    return {
        status,
        orders,
        coverage,
        accounts,
        totals: {
            netLiquidationBase: sumBase('netLiquidation'),
            brokerCashBase: sumBase('totalCash'),
            settledCashBase: sumBase('settledCash'),
            buyingPowerBase: sumBase('buyingPower'),
            brokerUnrealizedBase: sumBase('unrealizedPnl'),
            brokerRealizedTodayBase: sumBase('realizedPnl'),
            committed,
            uncommittedCashBase: cashBase - committed.committedBase,
            remainingRiskBase,
            unprotectedValueBase,
            proposedRiskBase,
            protection,
            missingFx: [...missingFx],
        },
        earnings,
        bySector,
        realizedFromExecutions: { base: realizedBase, count: realizedCount, missingFx: realizedMissing },
        performance,
        flows,
        recentExecutions: recent.map((e) => ({ execId: e.execId, symbol: e.symbol, side: e.side, shares: e.shares, price: e.price, currency: e.currency, time: iso(e.time)!, commission: num(e.commission), sources: e.sources ?? [] })),
    };
}

export async function getSyncLogs(userId: string, limit = 30) {
    const db = await connectToDatabase();
    const logs = await syncLogModel(db).find({ userId }).sort({ at: -1 }).limit(limit).lean();
    return logs.map((l) => ({ id: String(l._id), kind: l.kind, ok: l.ok, message: l.message, counts: (l.counts ?? null) as Record<string, number> | null, at: iso(l.at)! }));
}

// ---- Reconciliation ----

export type ReconcileView = {
    candidates: { manualId: string; manualLabel: string; matches: { brokerId: string; label: string; confidence: 'exact' | 'likely' | 'weak'; reason: string; quantityDiffers: boolean }[] }[];
    merged: { manualId: string; label: string }[];
};

export async function loadReconciliation(userId: string, portfolio: PortfolioView): Promise<ReconcileView> {
    const side = (r: PositionRow) => ({ id: r.id, instrumentId: r.instrument.id, conid: r.instrument.ibkrConid, assetType: r.instrument.assetType, symbol: r.instrument.symbol, exchange: r.instrument.exchange, currency: r.instrument.currency, quantity: r.quantity });
    const label = (r: PositionRow) => `${r.instrument.symbol} · ${r.instrument.exchange} · ${r.quantity} @ ${r.avgCost} ${r.instrument.currency}${r.broker ? ` · ${r.broker.accountId}` : ''}`;
    const brokers = portfolio.open.filter((r) => r.source === 'ibkr');
    const candidates = brokers.length
        ? portfolio.open.filter((r) => r.source === 'manual').flatMap((m) => {
            const matches = reconcileCandidates(side(m), brokers.map(side)).map((x) => ({ ...x, label: label(brokers.find((b) => b.id === x.brokerId)!) }));
            return matches.length ? [{ manualId: m.id, manualLabel: label(m), matches }] : [];
        })
        : [];
    const db = await connectToDatabase();
    const merged = await positionModel(db).find({ userId, source: 'manual', mergedIntoId: { $exists: true } }).lean();
    const insts = merged.length ? await instrumentModel(db).find({ userId, _id: { $in: merged.map((m) => m.instrumentId) } }, { symbol: 1, exchange: 1 }).lean() : [];
    return {
        candidates,
        merged: merged.map((m) => {
            const i = insts.find((x) => String(x._id) === String(m.instrumentId));
            return { manualId: String(m._id), label: `Manual ${i?.symbol ?? '?'} · ${i?.exchange ?? ''} (${m.quantity})` };
        }),
    };
}
