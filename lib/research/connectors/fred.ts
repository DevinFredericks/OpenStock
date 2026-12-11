// Federal Reserve Economic Data via the public CSV download (no key). Observations are as published by FRED with
// their own dates; "." means no observation and is skipped, never filled.

import { cached } from '@/lib/research/cache.server';
import { getText, type Http } from '@/lib/research/http';
import { makeEvidence, type EvidenceSet } from '@/lib/research/evidence';

export type FredSeriesId = 'DGS10' | 'DGS2' | 'DGS3MO' | 'WALCL' | 'RRPONTSYD' | 'BAMLH0A0HYM2' | 'NFCI' | 'DTWEXBGS' | 'CPIAUCSL' | 'UNRATE' | 'T10YIE' | 'SOFR';

export const FRED_SERIES: Record<FredSeriesId, { title: string; unit: string; frequency: string }> = {
    DGS10: { title: '10-year Treasury yield', unit: '%', frequency: 'daily' },
    DGS2: { title: '2-year Treasury yield', unit: '%', frequency: 'daily' },
    DGS3MO: { title: '3-month Treasury bill yield', unit: '%', frequency: 'daily' },
    WALCL: { title: 'Fed total assets (balance sheet)', unit: 'USD millions', frequency: 'weekly (Wednesday)' },
    RRPONTSYD: { title: 'Overnight reverse repo (ON RRP) usage', unit: 'USD billions', frequency: 'daily' },
    BAMLH0A0HYM2: { title: 'US high-yield option-adjusted spread', unit: 'percentage points', frequency: 'daily' },
    NFCI: { title: 'Chicago Fed National Financial Conditions Index', unit: 'index (0 = average; positive = tighter)', frequency: 'weekly' },
    DTWEXBGS: { title: 'Trade-weighted US dollar index (broad)', unit: 'index', frequency: 'daily' },
    CPIAUCSL: { title: 'Consumer price index (all urban)', unit: 'index', frequency: 'monthly' },
    UNRATE: { title: 'Unemployment rate', unit: '%', frequency: 'monthly' },
    T10YIE: { title: '10-year breakeven inflation', unit: '%', frequency: 'daily' },
    SOFR: { title: 'Secured overnight financing rate', unit: '%', frequency: 'daily' },
};

export type Observation = { d: string; v: number };

export function parseFredCsv(csv: string): Observation[] {
    const out: Observation[] = [];
    for (const line of csv.trim().split('\n').slice(1)) {
        const [d, raw] = line.split(',');
        const v = Number(raw);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d) && raw?.trim() !== '.' && Number.isFinite(v)) out.push({ d, v });
    }
    return out;
}

// Value on or before a date (no look-ahead)
export const asOf = (obs: Observation[], d: string): Observation | null => { for (let i = obs.length - 1; i >= 0; i--) if (obs[i].d <= d) return obs[i]; return null; };

export async function fredSeries(ids: FredSeriesId[], o: { http?: Http; now?: Date; force?: boolean } = {}): Promise<EvidenceSet & { series: Partial<Record<FredSeriesId, Observation[]>> }> {
    const now = o.now ?? new Date();
    const start = new Date(now.getTime() - 400 * 86_400_000).toISOString().slice(0, 10);
    const out: EvidenceSet & { series: Partial<Record<FredSeriesId, Observation[]>> } = { items: [], gaps: [], series: {} };
    for (const id of ids) {
        const meta = FRED_SERIES[id];
        const r = await cached(`fred:${id}:${now.toISOString().slice(0, 10)}`, 6 * 3_600_000, async () => parseFredCsv(await getText('FRED', `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${start}`, { http: o.http })), { force: o.force, staleOkMs: 7 * 86_400_000 });
        if (!r.ok || !r.data.length) { out.gaps.push({ source: 'FRED', topic: meta.title, reason: r.ok ? 'no observations' : r.error }); continue; }
        const obs = r.data;
        out.series[id] = obs;
        const last = obs[obs.length - 1];
        const back = (days: number) => asOf(obs, new Date(Date.parse(last.d) - days * 86_400_000).toISOString().slice(0, 10));
        const m1 = back(30), m3 = back(91), y1 = back(365);
        out.items.push(makeEvidence({
            key: `${id}:${last.d}`, kind: 'macro', title: `${meta.title} (${id})`, publisher: 'FRED, Federal Reserve Bank of St. Louis', url: `https://fred.stlouisfed.org/series/${id}`,
            publishedAt: null, eventDate: last.d, retrievedAt: r.retrievedAt.toISOString(), cache: r.state, structured: true,
            data: { series: id, unit: meta.unit, frequency: meta.frequency, latest: last.v, latestDate: last.d, change1m: m1 ? +(last.v - m1.v).toFixed(4) : null, change3m: m3 ? +(last.v - m3.v).toFixed(4) : null, change1y: y1 ? +(last.v - y1.v).toFixed(4) : null }, excerpt: null,
        }));
    }
    return out;
}
