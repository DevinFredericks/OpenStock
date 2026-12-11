// Analysis for one stock page: price history, SMA series, evaluation and screens (the same analyseItem the runs
// use), and the overlays for the chart: planned levels, holdings, IBKR working orders and fills.

import { connectToDatabase } from '@/database/mongoose';
import { brokerOrderModel } from '@/database/models/broker-order.model';
import { executionModel } from '@/database/models/execution.model';
import { instrumentModel } from '@/database/models/instrument.model';
import { investmentPlanModel } from '@/database/models/investment-plan.model';
import { portfolioAccountModel } from '@/database/models/portfolio-account.model';
import { positionModel } from '@/database/models/position.model';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { analyseItem, getAnalysisSettings, type ScreenRow, type UniverseItem } from '@/lib/analysis/run.server';
import { sma } from '@/lib/analysis/indicators';
import { orderRole } from '@/lib/ibkr/orders';
import { calendarFor } from '@/lib/market-history/calendar';
import { resolveHistoryTarget, type HistorySubject } from '@/lib/market-history/resolve';
import { getHistory } from '@/lib/market-history/store.server';
import type { StrategyProfileData } from '@/lib/strategy/profiles';
import { toInstrumentView } from '@/lib/terminal/portfolio.server';

export type ChartLine = { price: number; label: string; kind: 'planned_entry' | 'planned_stop' | 'planned_target' | 'avg_cost' | 'broker_stop' | 'broker_buy' | 'broker_sell' | 'attached_exit'; actual: boolean };
export type ChartMarker = { time: string; side: 'buy' | 'sell'; text: string };

export type StockAnalysis = {
    row: ScreenRow;
    bars: { time: string; open: number; high: number; low: number; close: number }[];
    smas: { n: 20 | 50 | 200; points: { time: string; value: number }[] }[];
    lines: ChartLine[];
    markers: ChartMarker[];
    environments: string[]; // of the accounts behind holdings/orders/fills shown
    currency: string | null;
};

const num = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

export async function loadStockAnalysis(userId: string, symbol: string, now = new Date()): Promise<StockAnalysis | null> {
    const db = await connectToDatabase();
    const sym = symbol.toUpperCase();
    const instruments = await instrumentModel(db).find({ userId, dataSymbol: sym }).lean();
    const plan = instruments.length
        ? await investmentPlanModel(db).findOne({ userId, instrumentId: { $in: instruments.map((i) => i._id) } }).sort({ updatedAt: -1 }).lean()
        : null;
    const inst = (plan && instruments.find((i) => String(i._id) === String(plan.instrumentId))) ?? instruments[0] ?? null;
    const view = inst ? toInstrumentView(inst) : null;

    const positions = instruments.length ? await positionModel(db).find({ userId, instrumentId: { $in: instruments.map((i) => i._id) }, status: 'open', mergedIntoId: { $exists: false } }).lean() : [];
    const accounts = await portfolioAccountModel(db).find({ userId }).lean();
    const accById = new Map(accounts.map((a) => [String(a._id), a]));
    const envOfAccount = (id: string) => { const a = accById.get(id); return !a ? 'unknown' : a.type === 'manual' ? 'manual' : a.broker?.environment ?? 'unknown'; };
    const envOfExternal = (ext: string) => { const a = accounts.find((x) => x.externalId === ext); return a ? envOfAccount(String(a._id)) : 'unknown'; };
    const conids = [...new Set([...instruments.map((i) => i.ibkrConid), ...positions.map((p) => p.broker?.conid)].filter((c): c is number => typeof c === 'number'))];
    const [orders, fills] = conids.length
        ? await Promise.all([
            brokerOrderModel(db).find({ userId, conid: { $in: conids }, active: true }).lean(),
            executionModel(db).find({ userId, conid: { $in: conids }, time: { $gte: new Date(now.getTime() - 2 * 366 * 86_400_000) } }).sort({ time: 1 }).lean(),
        ])
        : [[], []];

    const qtyByAccountConid = new Map(positions.filter((p) => p.broker).map((p) => [`${p.broker!.accountId}:${p.broker!.conid}`, p.quantity]));
    const tag = (env: string) => (env === 'paper' ? ' (paper)' : '');
    const brokerStops: number[] = [];
    const lines: ChartLine[] = [];
    const environments = new Set<string>();
    for (const o of orders) {
        const env = envOfExternal(o.accountId);
        environments.add(env);
        const role = orderRole({ action: o.action, orderType: o.orderType, whyHeld: o.whyHeld ?? null }, qtyByAccountConid.get(`${o.accountId}:${o.conid}`) ?? 0);
        const trigger = num(/TRAIL/i.test(o.orderType) ? o.trailStopPrice : o.auxPrice);
        const limit = num(o.lmtPrice);
        const qty = o.remaining ?? o.totalQuantity;
        if (role === 'exit_stop' && trigger !== null) { brokerStops.push(trigger); lines.push({ price: trigger, label: `Broker stop ${qty ?? ''}${tag(env)}`, kind: 'broker_stop', actual: true }); }
        else if (role === 'attached_exit' && (trigger ?? limit) !== null) lines.push({ price: (trigger ?? limit)!, label: `Attached exit, waits for entry${tag(env)}`, kind: 'attached_exit', actual: true });
        else if ((limit ?? trigger) !== null) lines.push({ price: (limit ?? trigger)!, label: `${o.action === 'BUY' ? 'Buy' : 'Sell'} ${o.orderType} ${qty ?? ''}${tag(env)}`, kind: o.action === 'BUY' ? 'broker_buy' : 'broker_sell', actual: true });
    }
    for (const p of positions) {
        const env = envOfAccount(String(p.accountId));
        environments.add(env);
        lines.push({ price: p.avgCost, label: `Avg cost ${p.quantity}${tag(env)}`, kind: 'avg_cost', actual: true });
        if (num(p.plannedStop) !== null) lines.push({ price: p.plannedStop!, label: 'Planned stop (holding)', kind: 'planned_stop', actual: false });
        if (num(p.plannedTarget) !== null) lines.push({ price: p.plannedTarget!, label: 'Planned target (holding)', kind: 'planned_target', actual: false });
    }
    if (plan && ['idea', 'watching', 'ready', 'active'].includes(plan.status)) {
        if (num(plan.entryLow) !== null) lines.push({ price: plan.entryLow!, label: plan.entryHigh && plan.entryHigh !== plan.entryLow ? 'Planned entry low' : 'Planned entry', kind: 'planned_entry', actual: false });
        if (num(plan.entryHigh) !== null && plan.entryHigh !== plan.entryLow) lines.push({ price: plan.entryHigh!, label: 'Planned entry high', kind: 'planned_entry', actual: false });
        if (num(plan.stopLoss) !== null) lines.push({ price: plan.stopLoss!, label: 'Planned stop', kind: 'planned_stop', actual: false });
        if (num(plan.target) !== null) lines.push({ price: plan.target!, label: 'Planned target', kind: 'planned_target', actual: false });
    }
    const markers: ChartMarker[] = fills.map((e) => {
        const env = envOfExternal(e.accountId);
        environments.add(env);
        return { time: new Date(e.time).toISOString().slice(0, 10), side: e.side === 'BOT' ? 'buy' : 'sell', text: `${e.side === 'BOT' ? 'B' : 'S'} ${e.shares} @ ${e.price}${env === 'paper' ? ' P' : ''}` };
    });

    // Evaluation and screens exactly as an analysis run would produce them
    const subject: HistorySubject = view
        ? { assetType: view.assetType, symbol: view.symbol, exchange: view.exchange, currency: view.currency, dataSymbol: view.dataSymbol, ibkrConid: view.ibkrConid }
        : { assetType: sym.includes(':') ? 'crypto' : 'stock', symbol: sym, exchange: null, currency: null, dataSymbol: sym, ibkrConid: null };
    const first = positions[0];
    const item: UniverseItem = {
        key: view ? `i:${view.id}` : `w:${sym}`, symbol: view?.symbol ?? sym, name: view?.name ?? '', instrument: view, subject, sources: [], watchlists: [],
        holding: first ? { positionId: String(first._id), accountId: String(first.accountId), accountName: accById.get(String(first.accountId))?.name ?? '', quantity: first.quantity, avgCost: first.avgCost, plannedStop: num(first.plannedStop), brokerStops } : null,
        plan: plan ? { id: String(plan._id), status: plan.status, entryLow: num(plan.entryLow), entryHigh: num(plan.entryHigh), stop: num(plan.stopLoss), target: num(plan.target), strategyProfileId: plan.strategyProfileId ?? null } : null,
    };
    const [settings, profile] = await Promise.all([
        getAnalysisSettings(userId),
        plan?.strategyProfileId ? strategyProfileModel(db).findOne({ _id: plan.strategyProfileId, userId }).lean() : Promise.resolve(null),
    ]);
    const row = await analyseItem(item, { settings, profile: profile as (StrategyProfileData & { _id: unknown }) | null, benchmarks: new Map(), now });
    if (positions.length > 1) row.evaluation?.warnings.push(`${positions.length} holdings in different accounts: screens use the first (${item.holding?.accountName}); all are drawn on the chart`);

    // Bars for the chart (same cached series the evaluation used)
    const target = resolveHistoryTarget(subject, settings.historySource);
    const h = target.ok ? await getHistory(target, calendarFor(subject.exchange, { dataSymbol: subject.dataSymbol, assetType: subject.assetType }), { now, cacheOnly: true }) : null;
    const bars = (h?.bars ?? []).map((b) => ({ time: b.d, open: b.o, high: b.h, low: b.l, close: b.c }));
    const closes = bars.map((b) => b.close);
    const smas = ([20, 50, 200] as const).map((n) => {
        const s = sma(closes, n);
        return { n, points: bars.flatMap((b, i) => (s[i] === null ? [] : [{ time: b.time, value: s[i]! }])) };
    });

    return { row, bars, smas, lines, markers, environments: [...environments], currency: row.currency };
}
