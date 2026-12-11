// Fundamentals computed deterministically from SEC XBRL company facts. Every number keeps the filing it came from
// (form, accession, filed date) so a model can cite it and a person can check it. Ratios are computed here, never by
// a model. Pure.

type FactRow = { start?: string; end: string; val: number; accn: string; fy?: number; fp?: string; form: string; filed: string; frame?: string };
type CompanyFacts = { cik: number | string; entityName: string; facts: Record<string, Record<string, { units: Record<string, FactRow[]> }>> };

export type SourcedValue = { value: number; periodStart: string | null; periodEnd: string; form: string; accession: string; filed: string; tag: string };

export type AnnualRow = { periodEnd: string; revenue: SourcedValue | null; grossProfit: SourcedValue | null; operatingIncome: SourcedValue | null; netIncome: SourcedValue | null; epsDiluted: SourcedValue | null; operatingCashFlow: SourcedValue | null; capex: SourcedValue | null };

export type Fundamentals = {
    cik: string;
    entityName: string;
    currency: 'USD';
    annual: AnnualRow[]; // newest first, up to 5 fiscal years
    latestQuarter: { periodEnd: string; revenue: SourcedValue | null; revenuePriorYear: SourcedValue | null; netIncome: SourcedValue | null; netIncomePriorYear: SourcedValue | null } | null;
    balance: { cash: SourcedValue | null; longTermDebt: SourcedValue | null; debtCurrent: SourcedValue | null; equity: SourcedValue | null };
    sharesOutstanding: SourcedValue | null;
    derived: Record<string, { value: number | null; formula: string }>;
    gaps: string[];
    latestFiling: { form: string; filed: string; accession: string } | null;
};

const TAGS = {
    revenue: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax'],
    grossProfit: ['GrossProfit'],
    operatingIncome: ['OperatingIncomeLoss'],
    netIncome: ['NetIncomeLoss', 'ProfitLoss'],
    epsDiluted: ['EarningsPerShareDiluted'],
    operatingCashFlow: ['NetCashProvidedByUsedInOperatingActivities'],
    capex: ['PaymentsToAcquirePropertyPlantAndEquipment'],
    cash: ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'],
    longTermDebt: ['LongTermDebtNoncurrent', 'LongTermDebt'],
    debtCurrent: ['LongTermDebtCurrent', 'DebtCurrent'],
    equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
} as const;

const ANNUAL_FORMS = new Set(['10-K', '10-K/A', '20-F', '20-F/A', '40-F', '40-F/A']);
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

function rowsFor(f: CompanyFacts, tags: readonly string[], unit = 'USD'): { tag: string; rows: FactRow[] } | null {
    const g = f.facts['us-gaap'] ?? {};
    for (const t of tags) {
        const rows = g[t]?.units?.[unit];
        if (rows?.length) return { tag: t, rows };
    }
    return null;
}

const sv = (tag: string, r: FactRow): SourcedValue => ({ value: r.val, periodStart: r.start ?? null, periodEnd: r.end, form: r.form, accession: r.accn, filed: r.filed, tag });

// One value per period end: the latest filing wins (restatements replace originals).
function byEnd(rows: FactRow[], keep: (r: FactRow) => boolean): Map<string, FactRow> {
    const m = new Map<string, FactRow>();
    for (const r of rows) {
        if (!keep(r)) continue;
        const prev = m.get(r.end);
        if (!prev || r.filed > prev.filed) m.set(r.end, r);
    }
    return m;
}

const isAnnual = (r: FactRow) => !!r.start && ANNUAL_FORMS.has(r.form) && days(r.start, r.end) >= 330 && days(r.start, r.end) <= 400;
const isQuarter = (r: FactRow) => !!r.start && days(r.start, r.end) >= 80 && days(r.start, r.end) <= 100;

function latestInstant(f: CompanyFacts, tags: readonly string[]): SourcedValue | null {
    const found = rowsFor(f, tags);
    if (!found) return null;
    const m = byEnd(found.rows, (r) => !r.start);
    const last = [...m.values()].sort((a, b) => b.end.localeCompare(a.end))[0];
    return last ? sv(found.tag, last) : null;
}

export function computeFundamentals(f: CompanyFacts): Fundamentals {
    const gaps: string[] = [];
    const annualMaps: Partial<Record<keyof typeof TAGS, { tag: string; m: Map<string, FactRow> }>> = {};
    const quarterMaps: Partial<Record<keyof typeof TAGS, { tag: string; m: Map<string, FactRow> }>> = {};
    for (const k of ['revenue', 'grossProfit', 'operatingIncome', 'netIncome', 'epsDiluted', 'operatingCashFlow', 'capex'] as const) {
        const found = rowsFor(f, TAGS[k], k === 'epsDiluted' ? 'USD/shares' : 'USD');
        if (!found) { gaps.push(`${k}: not reported in XBRL (tags ${TAGS[k].join(', ')})`); continue; }
        annualMaps[k] = { tag: found.tag, m: byEnd(found.rows, isAnnual) };
        quarterMaps[k] = { tag: found.tag, m: byEnd(found.rows, isQuarter) };
    }
    const ends = [...(annualMaps.revenue?.m.keys() ?? annualMaps.netIncome?.m.keys() ?? [])].sort().reverse().slice(0, 5);
    const pick = (k: keyof typeof annualMaps, end: string) => { const a = annualMaps[k]; const r = a?.m.get(end); return a && r ? sv(a.tag, r) : null; };
    const annual: AnnualRow[] = ends.map((end) => ({ periodEnd: end, revenue: pick('revenue', end), grossProfit: pick('grossProfit', end), operatingIncome: pick('operatingIncome', end), netIncome: pick('netIncome', end), epsDiluted: pick('epsDiluted', end), operatingCashFlow: pick('operatingCashFlow', end), capex: pick('capex', end) }));
    if (!annual.length) gaps.push('No annual report (10-K/20-F) figures found');

    // Latest quarter and the same quarter a year earlier (period end 350-380 days before)
    let latestQuarter: Fundamentals['latestQuarter'] = null;
    const qRev = quarterMaps.revenue;
    const qNi = quarterMaps.netIncome;
    const qEnds = [...(qRev?.m.keys() ?? [])].sort().reverse();
    if (qEnds.length) {
        const end = qEnds[0];
        const prior = (q: typeof qRev) => { if (!q) return null; const p = [...q.m.values()].find((r) => days(r.end, end) >= 350 && days(r.end, end) <= 380); return p ? sv(q.tag, p) : null; };
        const cur = (q: typeof qRev) => { const r = q?.m.get(end); return q && r ? sv(q.tag, r) : null; };
        latestQuarter = { periodEnd: end, revenue: cur(qRev), revenuePriorYear: prior(qRev), netIncome: cur(qNi), netIncomePriorYear: prior(qNi) };
    } else gaps.push('No quarterly (10-Q) figures found');

    const balance = { cash: latestInstant(f, TAGS.cash), longTermDebt: latestInstant(f, TAGS.longTermDebt), debtCurrent: latestInstant(f, TAGS.debtCurrent), equity: latestInstant(f, TAGS.equity) };
    const sharesRows = f.facts.dei?.EntityCommonStockSharesOutstanding?.units?.shares ?? [];
    const lastShares = [...sharesRows].sort((a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed))[0];
    const sharesOutstanding = lastShares ? sv('dei:EntityCommonStockSharesOutstanding', lastShares) : null;

    const a0 = annual[0];
    const a3 = annual[3];
    const ratio = (n: SourcedValue | null | undefined, d: SourcedValue | null | undefined) => (n && d && d.value !== 0 ? n.value / d.value : null);
    const lq = latestQuarter;
    const derived: Fundamentals['derived'] = {
        grossMargin: { value: ratio(a0?.grossProfit, a0?.revenue), formula: 'gross profit / revenue, latest fiscal year' },
        operatingMargin: { value: ratio(a0?.operatingIncome, a0?.revenue), formula: 'operating income / revenue, latest fiscal year' },
        netMargin: { value: ratio(a0?.netIncome, a0?.revenue), formula: 'net income / revenue, latest fiscal year' },
        freeCashFlow: { value: a0?.operatingCashFlow && a0?.capex ? a0.operatingCashFlow.value - a0.capex.value : null, formula: 'operating cash flow − capital expenditure, latest fiscal year' },
        fcfMargin: { value: a0?.operatingCashFlow && a0?.capex && a0?.revenue?.value ? (a0.operatingCashFlow.value - a0.capex.value) / a0.revenue.value : null, formula: 'free cash flow / revenue, latest fiscal year' },
        revenueGrowthYoY: { value: annual[1]?.revenue && a0?.revenue ? a0.revenue.value / annual[1].revenue.value - 1 : null, formula: 'revenue, latest fiscal year vs the year before' },
        revenueCagr3y: { value: a3?.revenue && a0?.revenue && a3.revenue.value > 0 ? (a0.revenue.value / a3.revenue.value) ** (1 / 3) - 1 : null, formula: 'compound annual revenue growth over three fiscal years' },
        latestQuarterRevenueYoY: { value: lq?.revenue && lq.revenuePriorYear ? lq.revenue.value / lq.revenuePriorYear.value - 1 : null, formula: 'latest quarter revenue vs the same quarter a year earlier' },
        netDebt: { value: balance.longTermDebt || balance.debtCurrent ? (balance.longTermDebt?.value ?? 0) + (balance.debtCurrent?.value ?? 0) - (balance.cash?.value ?? 0) : null, formula: 'long-term debt + current debt − cash, latest balance sheet' },
        debtToEquity: { value: balance.equity && balance.equity.value > 0 && (balance.longTermDebt || balance.debtCurrent) ? ((balance.longTermDebt?.value ?? 0) + (balance.debtCurrent?.value ?? 0)) / balance.equity.value : null, formula: '(long-term + current debt) / shareholders’ equity' },
    };
    const all = [...annual.flatMap((r) => Object.values(r).filter((v): v is SourcedValue => !!v && typeof v === 'object')), ...Object.values(balance).filter((v): v is SourcedValue => !!v)];
    const newest = all.sort((a, b) => b.filed.localeCompare(a.filed))[0];
    return { cik: String(f.cik).padStart(10, '0'), entityName: f.entityName, currency: 'USD', annual, latestQuarter, balance, sharesOutstanding, derived, gaps, latestFiling: newest ? { form: newest.form, filed: newest.filed, accession: newest.accession } : null };
}

// Market-dependent ratios need a verified price; computed here, not by a model.
export function valuation(f: Fundamentals, price: number | null): Record<string, { value: number | null; formula: string }> {
    const shares = f.sharesOutstanding?.value ?? null;
    const a0 = f.annual[0];
    const mcap = price !== null && shares ? price * shares : null;
    const fcf = f.derived.freeCashFlow.value;
    return {
        marketCap: { value: mcap, formula: 'verified price × shares outstanding (cover page of the latest filing)' },
        peTrailingFY: { value: price !== null && a0?.epsDiluted && a0.epsDiluted.value > 0 ? price / a0.epsDiluted.value : null, formula: 'price / diluted EPS of the latest fiscal year' },
        fcfYield: { value: mcap && fcf !== null ? fcf / mcap : null, formula: 'free cash flow (latest fiscal year) / market cap' },
        priceToSales: { value: mcap && a0?.revenue ? mcap / a0.revenue.value : null, formula: 'market cap / revenue (latest fiscal year)' },
    };
}
