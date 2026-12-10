// Prices and FX rates for the terminal, each with a timestamp and a freshness status. Server only.
// Missing data comes back as status 'unavailable' with price null; nothing is filled in.

import { getQuote } from '@/lib/actions/finnhub.actions';
import { getYahooDailyQuotes } from '@/lib/actions/yahoo.actions';
import { hasFinnhubQuotes } from '@/lib/markets';
import { QUOTE_TTL_SECONDS, isRealtime } from '@/lib/market-data';
import { isYahooSymbol } from '@/lib/yahoo';
import { classifyPrice } from '@/lib/terminal/freshness';
import type { DataStatus, PricePoint } from '@/lib/terminal/types';

const UNAVAILABLE: PricePoint = { price: null, changePercent: null, asOf: null, source: 'none', status: 'unavailable' };

// Quotes keyed by data symbol (the Finnhub or Yahoo symbol).
export async function getPricePoints(dataSymbols: string[], now = new Date()): Promise<Record<string, PricePoint>> {
    const symbols = [...new Set(dataSymbols.filter(Boolean).map((s) => s.toUpperCase()))];
    const yahoo = await getYahooDailyQuotes(symbols.filter(isYahooSymbol));

    const entries = await Promise.all(
        symbols.map(async (sym): Promise<[string, PricePoint]> => {
            const y = yahoo[sym];
            if (y) {
                const asOf = y.time ? new Date(y.time * 1000).toISOString() : null;
                return [sym, {
                    price: y.price,
                    changePercent: y.changePercent,
                    asOf,
                    source: 'yahoo',
                    status: classifyPrice({ price: y.price, asOf, source: 'yahoo', now, feedDelayed: true }),
                }];
            }
            if (!hasFinnhubQuotes(sym)) return [sym, UNAVAILABLE];
            const q = await getQuote(sym, QUOTE_TTL_SECONDS);
            if (!q?.c) return [sym, UNAVAILABLE];
            const asOf = q.t ? new Date(q.t * 1000).toISOString() : null;
            return [sym, {
                price: q.c,
                changePercent: typeof q.dp === 'number' ? q.dp : null,
                asOf,
                source: 'finnhub',
                // In cached mode quotes are shared for an hour, so even a fresh trade time is delayed for us
                status: classifyPrice({ price: q.c, asOf, source: 'finnhub', now, feedDelayed: !isRealtime }),
            }];
        }),
    );
    return Object.fromEntries(entries);
}

// A manual mark typed in by the user, labelled as such.
export function manualPricePoint(price: number, at: Date, now = new Date()): PricePoint {
    const asOf = at.toISOString();
    return { price, changePercent: null, asOf, source: 'manual', status: classifyPrice({ price, asOf, source: 'manual', now, feedDelayed: true }) };
}

export type FxRate = { rate: number | null; asOf: string | null; status: DataStatus };

type YahooFxJson = { chart?: { result?: Array<{ meta?: { regularMarketPrice?: number; regularMarketTime?: number } }> } };

// 1 unit of each currency in the base currency, from Yahoo's FX pairs (EURUSD=X). Base itself is exactly 1.
export async function getFxRates(currencies: string[], base: string, now = new Date()): Promise<Record<string, FxRate>> {
    const unique = [...new Set(currencies.map((c) => c.toUpperCase()))];
    const entries = await Promise.all(
        unique.map(async (cur): Promise<[string, FxRate]> => {
            if (cur === base) return [cur, { rate: 1, asOf: null, status: 'realtime' }];
            try {
                const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${cur}${base}=X?interval=1d&range=5d`, {
                    headers: { 'User-Agent': 'Mozilla/5.0' },
                    next: { revalidate: 3600 },
                    signal: AbortSignal.timeout(5000),
                });
                if (!res.ok) return [cur, { rate: null, asOf: null, status: 'unavailable' }];
                const meta = ((await res.json()) as YahooFxJson).chart?.result?.[0]?.meta;
                const rate = meta?.regularMarketPrice;
                if (typeof rate !== 'number' || !(rate > 0)) return [cur, { rate: null, asOf: null, status: 'unavailable' }];
                const asOf = meta?.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : null;
                return [cur, { rate, asOf, status: classifyPrice({ price: rate, asOf, source: 'yahoo', now, feedDelayed: true }) }];
            } catch (e) {
                console.error('FX rate error', cur, base, e);
                return [cur, { rate: null, asOf: null, status: 'unavailable' }];
            }
        }),
    );
    return Object.fromEntries(entries);
}
