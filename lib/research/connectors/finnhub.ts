// Finnhub: company news, market news, earnings calendar, company profile and provider-computed metrics.
// Uses the key already configured for the terminal (FINNHUB_API_KEY). Free tier: 60 calls/minute; company news
// covers North American companies for one year. News text is untrusted and goes to models fenced.

import { cached } from '@/lib/research/cache.server';
import { getJson, type Http } from '@/lib/research/http';
import { makeEvidence, type Evidence, type EvidenceSet } from '@/lib/research/evidence';
import { injectionSignals } from '@/lib/ai/privacy';

const BASE = 'https://finnhub.io/api/v1';
const PUBLISHER = 'Finnhub';
const key = () => (process.env.FINNHUB_API_KEYS || process.env.NEXT_PUBLIC_FINNHUB_API_KEY || process.env.FINNHUB_API_KEY || '').split(',')[0].trim();
const ymd = (d: Date) => d.toISOString().slice(0, 10);

export type NewsItem = { id: number | string; headline: string; source: string; url: string; datetime: number; summary: string; related?: string; category?: string };

export function newsEvidence(items: NewsItem[], retrievedAt: Date, state: Evidence['cache'], limit = 8): Evidence[] {
    const seen = new Set<string>();
    const out: Evidence[] = [];
    for (const n of [...items].sort((a, b) => b.datetime - a.datetime)) {
        if (!n.url || !n.headline) continue;
        const k = n.headline.toLowerCase().replace(/\W+/g, ' ').trim().slice(0, 80);
        if (seen.has(k)) continue; // syndicated duplicates
        seen.add(k);
        const text = `${n.headline}. ${n.summary ?? ''}`;
        const signals = injectionSignals(text);
        out.push(makeEvidence({ key: n.url, kind: 'news', title: n.headline.slice(0, 300), publisher: n.source || PUBLISHER, url: n.url, publishedAt: new Date(n.datetime * 1000).toISOString(), eventDate: null, retrievedAt: retrievedAt.toISOString(), cache: state, structured: false, data: null, excerpt: (n.summary ?? '').slice(0, 1200) || null, ...(signals.length ? { injectionSignals: signals } : {}) }));
        if (out.length >= limit) break;
    }
    return out;
}

const missingKey = (topic: string): EvidenceSet => ({ items: [], gaps: [{ source: PUBLISHER, topic, reason: 'FINNHUB_API_KEY is not set' }] });

export async function companyNews(symbol: string, o: { http?: Http; now?: Date; days?: number; force?: boolean } = {}): Promise<EvidenceSet> {
    if (!key()) return missingKey(`${symbol} news`);
    const now = o.now ?? new Date();
    const from = new Date(now.getTime() - (o.days ?? 14) * 86_400_000);
    const r = await cached(`finnhub:news:${symbol}:${ymd(now)}`, 2 * 3_600_000, () => getJson<NewsItem[]>(PUBLISHER, `${BASE}/company-news?symbol=${encodeURIComponent(symbol)}&from=${ymd(from)}&to=${ymd(now)}&token=${key()}`, { http: o.http }), { force: o.force, staleOkMs: 2 * 86_400_000 });
    if (!r.ok) return { items: [], gaps: [{ source: PUBLISHER, topic: `${symbol} news`, reason: r.error }] };
    const items = newsEvidence(Array.isArray(r.data) ? r.data : [], r.retrievedAt, r.state);
    return { items, gaps: items.length ? [] : [{ source: PUBLISHER, topic: `${symbol} news`, reason: `no company news in the last ${o.days ?? 14} days (free tier: North American companies only)` }] };
}

export async function marketNews(o: { http?: Http; now?: Date; force?: boolean } = {}): Promise<EvidenceSet> {
    if (!key()) return missingKey('market news');
    const now = o.now ?? new Date();
    const r = await cached(`finnhub:market-news:${ymd(now)}:${now.getUTCHours() >> 2}`, 2 * 3_600_000, () => getJson<NewsItem[]>(PUBLISHER, `${BASE}/news?category=general&token=${key()}`, { http: o.http }), { force: o.force, staleOkMs: 86_400_000 });
    if (!r.ok) return { items: [], gaps: [{ source: PUBLISHER, topic: 'market news', reason: r.error }] };
    return { items: newsEvidence(r.data ?? [], r.retrievedAt, r.state, 12), gaps: [] };
}

type EarningsRow = { date: string; epsActual: number | null; epsEstimate: number | null; hour: string; quarter: number; revenueActual: number | null; revenueEstimate: number | null; symbol: string; year: number };

export async function earningsCalendar(symbols: string[] | null, o: { http?: Http; now?: Date; days?: number; force?: boolean } = {}): Promise<EvidenceSet> {
    if (!key()) return missingKey('earnings calendar');
    const now = o.now ?? new Date();
    const to = new Date(now.getTime() + (o.days ?? 45) * 86_400_000);
    const from = new Date(now.getTime() - 7 * 86_400_000);
    const set: EvidenceSet = { items: [], gaps: [] };
    for (const sym of symbols ?? [null]) {
        const q = sym ? `&symbol=${encodeURIComponent(sym)}` : '';
        const r = await cached(`finnhub:earnings:${sym ?? 'all'}:${ymd(now)}`, 12 * 3_600_000, () => getJson<{ earningsCalendar: EarningsRow[] }>(PUBLISHER, `${BASE}/calendar/earnings?from=${ymd(from)}&to=${ymd(to)}${q}&token=${key()}`, { http: o.http }), { force: o.force });
        if (!r.ok) { set.gaps.push({ source: PUBLISHER, topic: `earnings dates${sym ? ` for ${sym}` : ''}`, reason: r.error }); continue; }
        const rows = r.data.earningsCalendar ?? [];
        if (sym && !rows.length) set.gaps.push({ source: PUBLISHER, topic: `earnings date for ${sym}`, reason: 'no report scheduled in the next 45 days (or not covered)' });
        for (const e of rows.slice(0, sym ? 3 : 40)) {
            set.items.push(makeEvidence({ key: `${e.symbol}:${e.year}Q${e.quarter}:${e.date}`, kind: 'earnings', title: `${e.symbol} reports ${e.year} Q${e.quarter} on ${e.date}${e.hour ? ` (${e.hour === 'bmo' ? 'before open' : e.hour === 'amc' ? 'after close' : e.hour})` : ''}`, publisher: PUBLISHER, url: null, publishedAt: null, eventDate: e.date, retrievedAt: r.retrievedAt.toISOString(), cache: r.state, structured: true, data: { ...e }, excerpt: null }));
        }
    }
    return set;
}

export async function companyProfile(symbol: string, o: { http?: Http; force?: boolean } = {}): Promise<EvidenceSet> {
    if (!key()) return missingKey(`${symbol} profile`);
    const set: EvidenceSet = { items: [], gaps: [] };
    const p = await cached(`finnhub:profile:${symbol}`, 7 * 86_400_000, () => getJson<Record<string, unknown>>(PUBLISHER, `${BASE}/stock/profile2?symbol=${encodeURIComponent(symbol)}&token=${key()}`, { http: o.http }), { force: o.force });
    if (p.ok && p.data && Object.keys(p.data).length) {
        set.items.push(makeEvidence({ key: `profile:${symbol}`, kind: 'profile', title: `${symbol} company profile`, publisher: PUBLISHER, url: typeof p.data.weburl === 'string' ? p.data.weburl : null, publishedAt: null, eventDate: typeof p.data.ipo === 'string' ? null : null, retrievedAt: p.retrievedAt.toISOString(), cache: p.state, structured: true, data: { name: p.data.name, industry: p.data.finnhubIndustry, country: p.data.country, exchange: p.data.exchange, currency: p.data.currency, marketCapitalizationMillions: p.data.marketCapitalization, sharesOutstandingMillions: p.data.shareOutstanding }, excerpt: null }));
    } else set.gaps.push({ source: PUBLISHER, topic: `${symbol} profile`, reason: p.ok ? 'not covered' : p.error });
    const m = await cached(`finnhub:metric:${symbol}`, 86_400_000, () => getJson<{ metric: Record<string, number | string | null> }>(PUBLISHER, `${BASE}/stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all&token=${key()}`, { http: o.http }), { force: o.force });
    if (m.ok && m.data?.metric && Object.keys(m.data.metric).length) {
        const pickKeys = ['peTTM', 'pbQuarterly', 'psTTM', 'epsGrowthTTMYoy', 'revenueGrowthTTMYoy', 'grossMarginTTM', 'operatingMarginTTM', 'netProfitMarginTTM', 'roeTTM', 'totalDebt/totalEquityQuarterly', 'currentRatioQuarterly', 'dividendYieldIndicatedAnnual', 'beta', '52WeekHigh', '52WeekLow'];
        const data: Record<string, unknown> = {};
        for (const k of pickKeys) if (m.data.metric[k] !== undefined && m.data.metric[k] !== null) data[k] = m.data.metric[k];
        set.items.push(makeEvidence({ key: `metric:${symbol}:${m.retrievedAt.toISOString().slice(0, 10)}`, kind: 'estimate', title: `${symbol} valuation and quality metrics (computed by Finnhub)`, publisher: PUBLISHER, url: null, publishedAt: null, eventDate: null, retrievedAt: m.retrievedAt.toISOString(), cache: m.state, structured: true, data, excerpt: null }));
    } else set.gaps.push({ source: PUBLISHER, topic: `${symbol} metrics`, reason: m.ok ? 'not covered' : m.error });
    return set;
}
