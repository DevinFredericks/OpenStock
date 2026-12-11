// Market series from Yahoo daily history (the same fetcher as Phase 3): commodities, volatility, the dollar,
// equity breadth proxies, credit ETFs and crypto. Statistics are computed here, never by a model.

import { cached } from '@/lib/research/cache.server';
import { fetchYahooHistory, type HttpFetch } from '@/lib/market-history/yahoo';
import { makeEvidence, type EvidenceSet } from '@/lib/research/evidence';
import type { Bar } from '@/lib/market-history/types';

export const MARKET_SERIES = {
    SPY: { title: 'S&P 500 (SPY)', group: 'equity' },
    RSP: { title: 'S&P 500 equal weight (RSP)', group: 'equity' },
    QQQ: { title: 'Nasdaq-100 (QQQ)', group: 'equity' },
    IWM: { title: 'Russell 2000 (IWM)', group: 'equity' },
    SMH: { title: 'Semiconductors (SMH)', group: 'equity' },
    '^VIX': { title: 'CBOE volatility index (VIX)', group: 'volatility' },
    'DX-Y.NYB': { title: 'US dollar index (DXY)', group: 'currency' },
    HYG: { title: 'High-yield corporate bonds (HYG)', group: 'credit' },
    LQD: { title: 'Investment-grade corporate bonds (LQD)', group: 'credit' },
    TLT: { title: '20+ year Treasuries (TLT)', group: 'rates' },
    'GC=F': { title: 'Gold futures', group: 'commodity' },
    'SI=F': { title: 'Silver futures', group: 'commodity' },
    'CL=F': { title: 'WTI crude oil futures', group: 'commodity' },
    'HG=F': { title: 'Copper futures', group: 'commodity' },
    'NG=F': { title: 'Natural gas futures', group: 'commodity' },
    'BTC-USD': { title: 'Bitcoin', group: 'crypto' },
    'ETH-USD': { title: 'Ether', group: 'crypto' },
} as const;
export type MarketSymbol = keyof typeof MARKET_SERIES;

export type SeriesStats = { last: number; lastDate: string; change1m: number | null; change3m: number | null; change1y: number | null; sma50: number | null; sma200: number | null; above200: boolean | null; drawdownFrom52wHigh: number | null };

export function seriesStats(bars: Bar[]): SeriesStats | null {
    if (!bars.length) return null;
    const c = bars.map((b) => b.c);
    const last = c[c.length - 1];
    const ch = (n: number) => (c.length > n ? last / c[c.length - 1 - n] - 1 : null);
    const sma = (n: number) => (c.length >= n ? c.slice(-n).reduce((a, b) => a + b, 0) / n : null);
    const s200 = sma(200);
    const hi = Math.max(...c.slice(-252));
    return { last, lastDate: bars[bars.length - 1].d, change1m: ch(21), change3m: ch(63), change1y: ch(252), sma50: sma(50), sma200: s200, above200: s200 === null ? null : last > s200, drawdownFrom52wHigh: hi > 0 ? last / hi - 1 : null };
}

const infoFor = (sym: string) => (MARKET_SERIES as Record<string, { title: string; group: string }>)[sym] ?? { title: sym, group: /-USD$/.test(sym) ? 'crypto' : 'equity' };

export async function marketSeries(symbols: string[], o: { http?: HttpFetch; now?: Date; force?: boolean } = {}): Promise<EvidenceSet & { stats: Partial<Record<string, SeriesStats>>; bars: Partial<Record<string, Bar[]>> }> {
    const now = o.now ?? new Date();
    const out: EvidenceSet & { stats: Partial<Record<string, SeriesStats>>; bars: Partial<Record<string, Bar[]>> } = { items: [], gaps: [], stats: {}, bars: {} };
    for (const sym of symbols) {
        const r = await cached(`yahoo:series:${sym}:${now.toISOString().slice(0, 13)}`, 3_600_000, async () => {
            const res = await fetchYahooHistory(sym, 'full', o.http);
            if (!res.ok) throw new Error(`Yahoo: ${res.error.message}`);
            return { bars: res.data.bars, currency: res.data.currency };
        }, { force: o.force, staleOkMs: 3 * 86_400_000 });
        if (!r.ok) { out.gaps.push({ source: 'Yahoo Finance', topic: infoFor(sym).title, reason: r.error }); continue; }
        const stats = seriesStats(r.data.bars);
        if (!stats) { out.gaps.push({ source: 'Yahoo Finance', topic: infoFor(sym).title, reason: 'no bars' }); continue; }
        out.stats[sym] = stats;
        out.bars[sym] = r.data.bars;
        out.items.push(makeEvidence({ key: `${sym}:${stats.lastDate}`, kind: 'market', title: infoFor(sym).title, publisher: 'Yahoo Finance (daily bars, unofficial)', url: `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}`, publishedAt: null, eventDate: stats.lastDate, retrievedAt: r.retrievedAt.toISOString(), cache: r.state, structured: true, data: { symbol: sym, group: infoFor(sym).group, currency: r.data.currency, ...stats }, excerpt: null }));
    }
    return out;
}
