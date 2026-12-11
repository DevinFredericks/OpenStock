// Mandates against real data: assignments joined to positions, IBKR orders and fills; FX to each mandate's
// currency; real cash shared between mandates once. Read-only towards the broker.

import { connectToDatabase } from '@/database/mongoose';
import { executionModel } from '@/database/models/execution.model';
import { mandateAssignmentModel, type IMandateAssignment } from '@/database/models/mandate-assignment.model';
import { mandateModel, type IMandate } from '@/database/models/mandate.model';
import { allocateCash, mandateStatus, type LedgerInput, type MandateConfig, type MandateStatus } from '@/lib/deploy/mandate';
import { loadBrokerView, type BrokerView, type OrderRow } from '@/lib/ibkr/view.server';
import { getFxRates } from '@/lib/terminal/market.server';
import { loadPortfolio, type PortfolioView, type PositionRow } from '@/lib/terminal/portfolio.server';

export type Environment = 'paper' | 'live' | 'manual' | 'unknown';

// Paper money never mixes with real money. Manual accounts hold real positions, so they may join live accounts.
export function environmentsCompatible(envs: Environment[]): { ok: true } | { ok: false; reason: string } {
    const set = new Set(envs);
    if (set.has('unknown')) return { ok: false, reason: 'An IBKR account with an unknown environment (paper or live) cannot be used in a mandate until it has synced' };
    if (set.has('paper') && set.size > 1) return { ok: false, reason: 'A mandate cannot mix paper and real-money accounts' };
    return { ok: true };
}

export function accountEnvironments(p: PortfolioView, b: BrokerView): Map<string, Environment> {
    const envByExternal = new Map(b.accounts.map((a) => [a.accountId, a.environment]));
    return new Map(p.accounts.map((a) => {
        if (a.type === 'manual') return [a.id, 'manual' as const];
        const env = envByExternal.get(a.externalId ?? '');
        return [a.id, env === 'paper' || env === 'live' ? env : 'unknown'] as const;
    }));
}

export type MandateRow = {
    id: string;
    name: string;
    description: string;
    status: IMandate['status'];
    config: MandateConfig;
    eligibleWatchlists: string[];
    eligibleAssetTypes: string[];
    strategyProfileId: string | null;
    environment: Environment | 'none';
    result: MandateStatus;
    fundableNowBase: number;
    cashShortfallBase: number;
    exposureBySymbol: Record<string, number>; // attributed market value per symbol, mandate currency
    assignments: { id: string; kind: IMandateAssignment['kind']; ref: string; label: string; note: string | null }[];
    fxNote: string | null;
};

export type ReconcileItem = { kind: IMandateAssignment['kind']; ref: string; accountId: string; environment: Environment; label: string; time: string | null; mandateId: string | null };

export type DeploymentView = {
    baseCurrency: string;
    mandates: MandateRow[];
    unassigned: ReconcileItem[];
    cashByAccount: { accountId: string; name: string; environment: Environment; uncommittedBase: number }[];
    gaps: string[];
    accounts: { id: string; name: string; environment: Environment }[];
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

export function toConfig(m: Pick<IMandate, 'name' | 'budget' | 'baseCurrency' | 'startDate' | 'horizonDays' | 'minCashReserve' | 'maxPositionPct' | 'maxSectorPct' | 'maxAggregateRiskPct' | 'riskPerTrade' | 'minRewardRisk' | 'pacing' | 'recycle' | 'accountIds' | 'priority'> & { _id: unknown }): MandateConfig {
    return {
        id: String(m._id), name: m.name, budget: m.budget, baseCurrency: m.baseCurrency, startDate: m.startDate, horizonDays: m.horizonDays ?? null,
        minCashReserve: m.minCashReserve ?? 0, maxPositionPct: m.maxPositionPct ?? null, maxSectorPct: m.maxSectorPct ?? null, maxAggregateRiskPct: m.maxAggregateRiskPct ?? null,
        riskPerTrade: { basis: m.riskPerTrade.basis, value: m.riskPerTrade.value }, minRewardRisk: m.minRewardRisk ?? null,
        pacing: { daily: m.pacing?.daily ?? null, weekly: m.pacing?.weekly ?? null }, recycle: m.recycle, accountIds: m.accountIds ?? [], priority: m.priority ?? 100,
    };
}

export async function loadDeployment(userId: string, now = new Date(), preloaded?: { portfolio: PortfolioView; broker: BrokerView }): Promise<DeploymentView> {
    const db = await connectToDatabase();
    const portfolio = preloaded?.portfolio ?? (await loadPortfolio(userId, now));
    const [broker, mandates, assignments] = await Promise.all([
        preloaded?.broker ?? loadBrokerView(userId, portfolio, now, { probe: false }),
        mandateModel(db).find({ userId }).sort({ priority: 1, createdAt: 1 }).lean(),
        mandateAssignmentModel(db).find({ userId }).lean(),
    ]);
    const gaps: string[] = [];
    const envOf = accountEnvironments(portfolio, broker);
    const accountByExternal = new Map(portfolio.accounts.filter((a) => a.externalId).map((a) => [a.externalId!, a.id]));
    const ibkrIds = portfolio.accounts.filter((a) => a.externalId).map((a) => a.externalId!);
    const executions = ibkrIds.length ? await executionModel(db).find({ userId, accountId: { $in: ibkrIds } }).sort({ time: 1 }).lean() : [];

    // FX: every currency involved, to every mandate currency (via getFxRates per base)
    const currencies = new Set<string>([portfolio.settings.baseCurrency, ...portfolio.open.map((r) => r.instrument.currency), ...executions.map((e) => e.currency), ...broker.orders.map((o) => o.currency)]);
    const bases = [...new Set(mandates.map((m) => m.baseCurrency))];
    const fxByBase = new Map(await Promise.all(bases.map(async (b) => [b, await getFxRates([...currencies], b, now)] as const)));
    const rate = (from: string, base: string) => fxByBase.get(base)?.[from.toUpperCase()]?.rate ?? (from.toUpperCase() === base ? 1 : null);
    const conv = (amount: number | null, from: string, base: string) => { const r = rate(from, base); return isNum(amount) && isNum(r) ? amount * r : null; };

    const byKindRef = new Map(assignments.map((a) => [`${a.kind}:${a.ref}`, a]));
    const positionById = new Map(portfolio.open.map((r) => [r.id, r]));
    const orderByPerm = new Map(broker.orders.map((o) => [String(o.permId), o]));
    const commitmentByPerm = new Map(broker.totals.committed.items.filter((c) => c.permId !== null).map((c) => [String(c.permId), c]));
    const positionByAccountConid = new Map(portfolio.open.filter((r) => r.broker).map((r) => [`${r.broker!.accountId}:${r.broker!.conid}`, r]));

    // Which mandate owns each fill: a direct execution assignment wins over its order's assignment
    const fillOwner = (e: { execId: string; permId?: number }) => byKindRef.get(`execution:${e.execId}`)?.mandateId ?? (e.permId ? byKindRef.get(`order:${e.permId}`)?.mandateId : undefined) ?? null;

    // Uncommitted cash per account in the portfolio base currency: cash less pending buys placed from that account
    const pBase = portfolio.settings.baseCurrency;
    const cashBase = new Map<string, number>();
    for (const c of portfolio.cash) {
        if (!isNum(c.amountBase)) { gaps.push(`${c.accountName}: ${c.currency} cash has no FX rate to ${pBase}`); continue; }
        cashBase.set(c.accountId, (cashBase.get(c.accountId) ?? 0) + c.amountBase);
    }
    for (const it of broker.totals.committed.items) {
        if (it.conditional || !isNum(it.amountBase) || it.permId === null) continue;
        const o = orderByPerm.get(String(it.permId));
        const acc = o ? accountByExternal.get(o.accountId) : undefined;
        if (acc) cashBase.set(acc, (cashBase.get(acc) ?? 0) - it.amountBase);
    }

    const rows: MandateRow[] = [];
    for (const m of mandates) {
        const config = toConfig(m);
        const id = String(m._id);
        const mine = assignments.filter((a) => a.mandateId === id);
        const base = m.baseCurrency;
        const ledger: LedgerInput = { openings: [], buys: [], sells: [], pending: [], holdings: [] };
        // attributed quantity per (account, conid or instrument) for exposure and risk
        const attributed = new Map<string, { qty: number; cost: number; position: PositionRow | null; symbol: string; currency: string; multiplier: number }>();
        const attr = (key: string, init: () => { position: PositionRow | null; symbol: string; currency: string; multiplier: number }) => {
            if (!attributed.has(key)) attributed.set(key, { qty: 0, cost: 0, ...init() });
            return attributed.get(key)!;
        };
        let usedCurrentFx = false;

        for (const a of mine.filter((x) => x.kind === 'position')) {
            const o = a.opening;
            if (!o) continue;
            const qty = o.quantity;
            // The cost converted when assigned is a fixed snapshot; converted live only if that rate was missing
            const fixed = isNum(o.costBase) ? o.costBase : null;
            ledger.openings.push({ ref: a.ref, conid: o.conid, instrumentId: o.instrumentId, asOf: new Date(o.asOf).toISOString(), costBase: o.currency === base ? o.costLocal : fixed ?? conv(o.costLocal, o.currency, base) });
            if (o.currency !== base && fixed === null) usedCurrentFx = true;
            const pos = positionById.get(a.ref) ?? null;
            const key = pos?.broker ? `${pos.broker.accountId}:${pos.broker.conid}` : `pos:${a.ref}`;
            const t = attr(key, () => ({ position: pos, symbol: pos?.instrument.symbol ?? a.ref, currency: o.currency, multiplier: pos?.instrument.multiplier ?? 1 }));
            t.qty += qty;
            t.cost += o.costLocal;
        }
        for (const e of executions) {
            if (fillOwner(e) !== id) continue;
            const local = e.shares * e.price * (e.multiplier ?? 1);
            const amount = conv(local, e.currency, base);
            if (e.currency !== base) usedCurrentFx = true;
            const time = new Date(e.time).toISOString();
            const key = `${e.accountId}:${e.conid}`;
            const t = attr(key, () => ({ position: positionByAccountConid.get(key) ?? null, symbol: e.symbol, currency: e.currency, multiplier: e.multiplier ?? 1 }));
            if (e.side === 'BOT') {
                ledger.buys.push({ ref: e.execId, conid: e.conid ?? null, time, costBase: amount });
                if (!ledger.openings.some((o) => o.conid === e.conid && time <= o.asOf)) { t.qty += e.shares; t.cost += local; }
            } else {
                const avg = t.qty > 0 ? t.cost / t.qty : null;
                const costLocal = avg !== null ? avg * e.shares : null;
                ledger.sells.push({ ref: e.execId, conid: e.conid ?? null, time, proceedsBase: amount, costBase: conv(costLocal, e.currency, base) });
                if (!ledger.openings.some((o) => o.conid === e.conid && time <= o.asOf)) { t.qty -= e.shares; if (avg !== null) t.cost -= avg * e.shares; }
            }
        }
        for (const a of mine.filter((x) => x.kind === 'order')) {
            const c = commitmentByPerm.get(a.ref);
            if (!c) continue; // filled, cancelled or not a purchase: nothing pending
            ledger.pending.push({ ref: a.ref, amountBase: c.amount !== null ? conv(c.amount, c.currency, base) : null, conditional: c.conditional });
        }
        for (const [key, t] of attributed) {
            if (Math.abs(t.qty) < 1e-9) continue;
            const pos = t.position;
            const price = pos?.price.price ?? null;
            const mv = isNum(price) ? conv(t.qty * price * t.multiplier, t.currency, base) : null;
            const cov = pos ? broker.coverage[pos.id] : undefined;
            const share = pos && pos.quantity !== 0 ? Math.min(1, Math.abs(t.qty / pos.quantity)) : 1;
            let riskBase: number | null = null;
            let riskSource: 'broker' | 'planned' | 'none' = 'none';
            if (cov && cov.coverage.status !== 'none' && isNum(cov.riskToStopBase)) {
                riskBase = conv(cov.riskToStopBase * share, pBase, base); // riskToStopBase is in the portfolio base
                riskSource = 'broker';
            } else if (pos && isNum(pos.plannedStop) && isNum(price)) {
                riskBase = conv(Math.max(0, (price - pos.plannedStop) * t.qty * t.multiplier), t.currency, base);
                riskSource = 'planned';
            }
            ledger.holdings.push({ ref: key, symbol: t.symbol, sector: pos?.instrument.sector ?? null, marketValueBase: mv, costBase: conv(t.cost, t.currency, base), riskBase, riskSource });
        }

        const envs = config.accountIds.map((a) => envOf.get(a) ?? 'unknown');
        const env = envs.length ? (envs.includes('paper') ? 'paper' : envs.includes('live') ? 'live' : envs[0]) : 'none';
        const labelFor = (a: (typeof mine)[number]) => {
            if (a.kind === 'position') { const p = positionById.get(a.ref); return p ? `${p.instrument.symbol} · ${p.accountName} (holding)` : `Position ${a.ref} (closed)`; }
            if (a.kind === 'order') { const o = orderByPerm.get(a.ref); return o ? `${o.action} ${o.totalQuantity ?? ''} ${o.symbol} ${o.orderType} · ${o.status}` : `Order ${a.ref} (no longer working)`; }
            const e = executions.find((x) => x.execId === a.ref);
            return e ? `${e.side === 'BOT' ? 'Bought' : 'Sold'} ${e.shares} ${e.symbol} @ ${e.price} · ${ymd(new Date(e.time))}` : `Fill ${a.ref}`;
        };
        rows.push({
            id, name: m.name, description: m.description ?? '', status: m.status, config,
            eligibleWatchlists: m.eligibleWatchlists ?? [], eligibleAssetTypes: m.eligibleAssetTypes ?? [], strategyProfileId: m.strategyProfileId ?? null,
            environment: env as MandateRow['environment'],
            result: mandateStatus(config, ledger, ymd(now)),
            fundableNowBase: 0, cashShortfallBase: 0,
            exposureBySymbol: ledger.holdings.reduce<Record<string, number>>((acc, h) => { if (isNum(h.marketValueBase)) acc[h.symbol] = (acc[h.symbol] ?? 0) + h.marketValueBase; return acc; }, {}),
            assignments: mine.map((a) => ({ id: String(a._id), kind: a.kind, ref: a.ref, label: labelFor(a), note: a.note ?? null })),
            fxNote: usedCurrentFx ? `Amounts in other currencies are converted to ${base} at current rates, not trade-date rates` : null,
        });
    }

    const uncommitted = new Map(cashBase);
    // Real cash, shared once between active mandates (converted from the portfolio base to each mandate's base)
    const active = rows.filter((r) => r.status === 'active');
    for (const b of bases) {
        const group = active.filter((r) => r.config.baseCurrency === b);
        if (!group.length) continue;
        const r = rate(pBase, b);
        if (!isNum(r)) { gaps.push(`No FX rate ${pBase}→${b}: cash available to ${b} mandates is unknown`); continue; }
        const cash = Object.fromEntries([...cashBase].map(([k, v]) => [k, v * r]));
        const alloc = allocateCash(group.map((m) => ({ id: m.id, priority: m.config.priority, remainingBase: m.result.remainingBase, paceRemainingBase: m.result.pace?.remainingPaceBase ?? null, accountIds: m.config.accountIds })), cash);
        for (const m of group) { m.fundableNowBase = alloc.fundable[m.id] ?? 0; m.cashShortfallBase = alloc.shortfall[m.id] ?? 0; }
        // Mandates in other currencies draw from the same cash: subtract what this group took (back in portfolio base)
        for (const [k, v] of Object.entries(alloc.cashLeft)) cashBase.set(k, v / r);
    }

    // Reconciliation: recent fills and working buys and open holdings not yet assigned anywhere
    const unassigned: ReconcileItem[] = [];
    const since = new Date(now.getTime() - 90 * 86_400_000);
    for (const e of executions) {
        if (new Date(e.time) < since || fillOwner(e)) continue;
        const acc = accountByExternal.get(e.accountId) ?? '';
        unassigned.push({ kind: 'execution', ref: e.execId, accountId: acc, environment: envOf.get(acc) ?? 'unknown', label: `${e.side === 'BOT' ? 'Bought' : 'Sold'} ${e.shares} ${e.symbol} @ ${e.price} ${e.currency}`, time: new Date(e.time).toISOString(), mandateId: null });
    }
    for (const o of broker.orders as OrderRow[]) {
        if (o.role !== 'entry' || byKindRef.has(`order:${o.permId}`)) continue;
        const acc = accountByExternal.get(o.accountId) ?? '';
        unassigned.push({ kind: 'order', ref: String(o.permId), accountId: acc, environment: envOf.get(acc) ?? 'unknown', label: `${o.action} ${o.remaining ?? o.totalQuantity ?? ''} ${o.symbol} ${o.orderType}${o.lmtPrice ? ` @ ${o.lmtPrice}` : ''} · ${o.status}`, time: o.lastSeenAt, mandateId: null });
    }
    for (const p of portfolio.open) {
        if (byKindRef.has(`position:${p.id}`)) continue;
        unassigned.push({ kind: 'position', ref: p.id, accountId: p.accountId, environment: envOf.get(p.accountId) ?? 'unknown', label: `${p.quantity} ${p.instrument.symbol} · avg ${p.avgCost} ${p.instrument.currency}`, time: p.openedAt, mandateId: null });
    }

    return {
        baseCurrency: pBase,
        mandates: rows,
        unassigned,
        cashByAccount: portfolio.accounts.map((a) => ({ accountId: a.id, name: a.name, environment: envOf.get(a.id) ?? 'unknown', uncommittedBase: uncommitted.get(a.id) ?? 0 })),
        gaps,
        accounts: portfolio.accounts.map((a) => ({ id: a.id, name: a.name, environment: envOf.get(a.id) ?? 'unknown' })),
    };
}
