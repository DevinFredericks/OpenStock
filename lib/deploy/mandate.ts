// Capital deployment mandates: how much of a budget has been used, is committed, came back, and can still be
// deployed. Pure. All amounts are in the mandate's base currency (converted by the caller, with FX gaps reported).
//
// Ledger (what counts against the budget):
//   openings  holdings assigned to the mandate, at their cost basis when assigned (a fixed snapshot)
//   buys      purchase fills assigned (directly, or through an assigned order). A fill in the same contract at or
//             before an opening's time is already inside that opening's cost and is excluded (no double count)
//   sells     sale fills assigned; capital returned per the mandate's rule:
//               none      nothing returns (the budget is a one-way allocation)
//               cost      the cost basis of what was sold returns (profits are not recycled)
//               proceeds  everything received returns, profits and losses included
//   pending   assigned working BUY orders, remaining quantity, valued as in Phase 2 (limit, trigger or price)
// Remaining = budget - purchases + returned - committed - minimum cash reserve.
// Cash across mandates: allocateCash() gives each mandate, in priority order, at most what is really left in its
// accounts (uncommitted cash: cash minus every pending buy). Margin and buying power are never inputs.

export type RiskBasis = 'budget' | 'equity' | 'remaining' | 'fixed';
export type RecycleRule = 'none' | 'cost' | 'proceeds';

export type MandateConfig = {
    id: string;
    name: string;
    budget: number;
    baseCurrency: string;
    startDate: string; // YYYY-MM-DD
    horizonDays: number | null;
    minCashReserve: number;
    maxPositionPct: number | null;
    maxSectorPct: number | null;
    maxAggregateRiskPct: number | null;
    riskPerTrade: { basis: RiskBasis; value: number }; // pct as a fraction for budget/equity/remaining; amount for fixed
    minRewardRisk: number | null;
    pacing: { daily: number | null; weekly: number | null };
    recycle: RecycleRule;
    accountIds: string[];
    priority: number; // lower first when cash is short
};

export type LedgerInput = {
    openings: { ref: string; conid: number | null; instrumentId: string | null; asOf: string; costBase: number | null }[];
    buys: { ref: string; conid: number | null; time: string; costBase: number | null }[];
    sells: { ref: string; conid: number | null; time: string; proceedsBase: number | null; costBase: number | null }[];
    pending: { ref: string; amountBase: number | null; conditional: boolean }[];
    holdings: { ref: string; symbol: string; sector: string | null; marketValueBase: number | null; costBase: number | null; riskBase: number | null; riskSource: 'broker' | 'planned' | 'none' }[];
};

export type MandateStatus = {
    purchasesBase: number;
    openingsBase: number;
    buysBase: number;
    returnedBase: number;
    realizedBase: number; // sells: proceeds - cost, where both known
    committedBase: number;
    conditionalBase: number;
    remainingBase: number;
    exposureBase: number;
    unrealizedBase: number | null;
    equityBase: number | null; // budget + realized + unrealized
    riskBase: number;
    riskUnknown: string[]; // holdings with no stop: risk cannot be estimated
    progress: number; // net deployed / budget
    committedPct: number;
    pace: { allowedToDateBase: number; remainingPaceBase: number; usedBase: number } | null;
    riskBudgetBase: number | null;
    riskBudgetReason: string | null;
    horizon: { endDate: string | null; daysLeft: number | null; elapsed: number };
    violations: string[];
    gaps: string[]; // amounts that could not be valued
    excludedBeforeOpening: string[]; // fills already inside an opening's cost
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const sum = (xs: (number | null)[]) => xs.reduce<number>((a, b) => a + (isNum(b) ? b : 0), 0);
const days = (from: string, to: string) => Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function mandateStatus(m: MandateConfig, l: LedgerInput, today: string): MandateStatus {
    const gaps: string[] = [];
    const violations: string[] = [];

    // Fills already inside an opening (same contract or instrument, at or before the opening's time)
    const covered = (conid: number | null, time: string) => l.openings.some((o) => o.conid !== null && o.conid === conid && time <= o.asOf);
    const excludedBeforeOpening = [...l.buys, ...l.sells].filter((x) => covered(x.conid, x.time)).map((x) => x.ref);
    const buys = l.buys.filter((b) => !covered(b.conid, b.time));
    const sells = l.sells.filter((s) => !covered(s.conid, s.time));

    for (const o of l.openings) if (!isNum(o.costBase)) gaps.push(`holding ${o.ref}: cost could not be converted`);
    for (const b of buys) if (!isNum(b.costBase)) gaps.push(`fill ${b.ref}: cost could not be converted`);
    for (const p of l.pending) if (!isNum(p.amountBase)) gaps.push(`order ${p.ref}: could not be valued`);

    const openingsBase = sum(l.openings.map((o) => o.costBase));
    const buysBase = sum(buys.map((b) => b.costBase));
    const purchasesBase = openingsBase + buysBase;
    const returnedBase = m.recycle === 'none' ? 0 : sum(sells.map((s) => (m.recycle === 'proceeds' ? s.proceedsBase : s.costBase)));
    if (m.recycle !== 'none') for (const s of sells) if (!isNum(m.recycle === 'proceeds' ? s.proceedsBase : s.costBase)) gaps.push(`sale ${s.ref}: ${m.recycle} unknown`);
    const realizedBase = sum(sells.map((s) => (isNum(s.proceedsBase) && isNum(s.costBase) ? s.proceedsBase - s.costBase : null)));
    const committedBase = sum(l.pending.filter((p) => !p.conditional).map((p) => p.amountBase));
    const conditionalBase = sum(l.pending.filter((p) => p.conditional).map((p) => p.amountBase));
    const remainingBase = m.budget - purchasesBase + returnedBase - committedBase - m.minCashReserve;

    const exposureBase = sum(l.holdings.map((h) => h.marketValueBase));
    const unpriced = l.holdings.filter((h) => !isNum(h.marketValueBase));
    if (unpriced.length) gaps.push(`${unpriced.length} holding(s) without a value in ${m.baseCurrency}`);
    const unrealizedBase = l.holdings.every((h) => isNum(h.marketValueBase) && isNum(h.costBase)) ? sum(l.holdings.map((h) => h.marketValueBase! - h.costBase!)) : null;
    const equityBase = unrealizedBase === null ? null : m.budget + realizedBase + unrealizedBase;
    const riskBase = sum(l.holdings.map((h) => h.riskBase));
    const riskUnknown = l.holdings.filter((h) => h.riskSource === 'none' || !isNum(h.riskBase)).map((h) => h.symbol);

    // Constraints, against the budget
    if (remainingBase < 0) violations.push(`Over-deployed: purchases and commitments exceed the budget less the reserve by ${(-remainingBase).toFixed(2)} ${m.baseCurrency}`);
    if (isNum(m.maxPositionPct)) {
        for (const h of l.holdings) if (isNum(h.marketValueBase) && h.marketValueBase > m.maxPositionPct * m.budget) violations.push(`${h.symbol} is ${(100 * h.marketValueBase / m.budget).toFixed(1)}% of the budget (maximum ${(100 * m.maxPositionPct).toFixed(1)}%)`);
    }
    if (isNum(m.maxSectorPct)) {
        const bySector = new Map<string, number>();
        for (const h of l.holdings) if (isNum(h.marketValueBase)) bySector.set(h.sector ?? 'Unclassified', (bySector.get(h.sector ?? 'Unclassified') ?? 0) + h.marketValueBase);
        for (const [s, v] of bySector) if (v > m.maxSectorPct * m.budget) violations.push(`${s} is ${(100 * v / m.budget).toFixed(1)}% of the budget (maximum ${(100 * m.maxSectorPct).toFixed(1)}%)`);
    }
    if (isNum(m.maxAggregateRiskPct) && riskBase > m.maxAggregateRiskPct * m.budget) violations.push(`Estimated risk to stops ${(100 * riskBase / m.budget).toFixed(2)}% of the budget exceeds ${(100 * m.maxAggregateRiskPct).toFixed(2)}%`);
    if (riskUnknown.length) violations.push(`No stop to estimate risk for: ${riskUnknown.join(', ')}`);

    // Pacing: allowances accrue by calendar day (or week) from the start date and roll forward when unused.
    // Applies to new purchases and commitments, not to holdings assigned as openings.
    const elapsed = Math.max(0, days(m.startDate, today));
    let pace: MandateStatus['pace'] = null;
    if (isNum(m.pacing.daily) || isNum(m.pacing.weekly)) {
        const started = today >= m.startDate;
        const caps = [m.budget];
        if (isNum(m.pacing.daily)) caps.push(started ? (elapsed + 1) * m.pacing.daily : 0);
        if (isNum(m.pacing.weekly)) caps.push(started ? (Math.floor(elapsed / 7) + 1) * m.pacing.weekly : 0);
        const allowed = Math.min(...caps);
        const used = buysBase + committedBase;
        pace = { allowedToDateBase: allowed, usedBase: used, remainingPaceBase: allowed - used };
    }

    let riskBudgetBase: number | null = null;
    let riskBudgetReason: string | null = null;
    const v = m.riskPerTrade.value;
    if (m.riskPerTrade.basis === 'fixed') riskBudgetBase = v;
    else if (m.riskPerTrade.basis === 'budget') riskBudgetBase = v * m.budget;
    else if (m.riskPerTrade.basis === 'remaining') riskBudgetBase = Math.max(0, v * remainingBase);
    else if (equityBase !== null) riskBudgetBase = v * equityBase;
    else riskBudgetReason = 'equity basis needs a value and cost for every holding';

    const endDate = isNum(m.horizonDays) ? new Date(Date.parse(`${m.startDate}T00:00:00Z`) + m.horizonDays * 86_400_000).toISOString().slice(0, 10) : null;

    return {
        purchasesBase, openingsBase, buysBase, returnedBase, realizedBase, committedBase, conditionalBase, remainingBase,
        exposureBase, unrealizedBase, equityBase, riskBase, riskUnknown,
        progress: m.budget > 0 ? (purchasesBase - returnedBase) / m.budget : 0,
        committedPct: m.budget > 0 ? committedBase / m.budget : 0,
        pace, riskBudgetBase, riskBudgetReason,
        horizon: { endDate, daysLeft: endDate ? days(today, endDate) : null, elapsed },
        violations, gaps, excludedBeforeOpening,
    };
}

// Shares real cash between mandates without counting any of it twice. Mandates draw in priority order from their
// own accounts' uncommitted cash (cash less every pending buy, assigned or not). Accounts shared by several
// mandates are drawn down once. Returns what each mandate can actually fund now.
export function allocateCash(
    mandates: { id: string; priority: number; remainingBase: number; paceRemainingBase: number | null; accountIds: string[] }[],
    cashByAccountBase: Record<string, number>,
): { fundable: Record<string, number>; shortfall: Record<string, number>; cashLeft: Record<string, number> } {
    const left = { ...cashByAccountBase };
    const fundable: Record<string, number> = {};
    const shortfall: Record<string, number> = {};
    for (const m of [...mandates].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1))) {
        let want = Math.max(0, Math.min(m.remainingBase, m.paceRemainingBase ?? Infinity));
        let got = 0;
        for (const acc of m.accountIds) {
            const avail = Math.max(0, left[acc] ?? 0);
            const take = Math.min(avail, want);
            left[acc] = (left[acc] ?? 0) - take;
            got += take;
            want -= take;
            if (want <= 0) break;
        }
        fundable[m.id] = got;
        shortfall[m.id] = Math.max(0, Math.min(m.remainingBase, m.paceRemainingBase ?? Infinity)) - got;
    }
    return { fundable, shortfall, cashLeft: left };
}
