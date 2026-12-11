// Which provider and which provider symbol price an instrument's daily history. Pure.
// The mapping is one-to-one or refused: an instrument is never priced from a different listing, a different quote
// currency or a lookalike pair. Refusals carry a reason that is shown in the UI.

import { calendarFor } from '@/lib/market-history/calendar';
import type { HistoryProviderId } from '@/lib/market-history/types';
import { normalizeYahooSymbol } from '@/lib/yahoo';

export type HistorySubject = {
    assetType: string;
    symbol: string;
    exchange: string | null;
    currency: string | null; // null = not known (a watchlist symbol with no instrument record): taken from the provider and shown
    dataSymbol: string | null;
    ibkrConid: number | null;
};

export type HistoryTarget =
    | { ok: true; provider: 'yahoo'; providerSymbol: string; expectedCurrency: string | null }
    | { ok: true; provider: 'ibkr'; providerSymbol: string; conid: number; expectedCurrency: string | null }
    | { ok: false; reason: string };

export type HistorySourcePreference = 'auto' | 'yahoo' | 'ibkr';

const HISTORY_TYPES = new Set(['stock', 'etf', 'fund', 'crypto']);

// Yahoo exchange suffixes (London .L, Tokyo .T, Frankfurt .F, Xetra .DE, ...)
const YAHOO_EXCHANGE_SUFFIXES = new Set([
    'L', 'IL', 'DE', 'F', 'BE', 'DU', 'HM', 'MU', 'SG', 'PA', 'AS', 'BR', 'LS', 'MI', 'MC', 'SW', 'VI', 'ST', 'OL', 'CO', 'HE', 'IR', 'WA',
    'TO', 'V', 'CN', 'NE', 'AX', 'NZ', 'T', 'HK', 'SS', 'SZ', 'KS', 'KQ', 'TW', 'TWO', 'NS', 'BO', 'SI', 'JK', 'BK', 'KL', 'SA', 'MX',
    'SR', 'JO', 'TA', 'QA', 'AE',
]);

// Finnhub / app data symbols to Yahoo chart symbols.
export function yahooSymbolFor(s: HistorySubject): { symbol: string } | { reason: string } {
    const data = (s.dataSymbol || '').trim().toUpperCase();
    if (s.assetType === 'crypto') {
        const sym = (data || s.symbol).toUpperCase();
        if (/^BINANCE:/.test(sym)) return { reason: `Yahoo has no ${sym} history (a Binance USDT pair); a USD pair is a different instrument and is not substituted` };
        const m = /^([A-Z0-9]{2,10})-?(USD|EUR|GBP)$/.exec(sym);
        if (m) return { symbol: `${m[1]}-${m[2]}` };
        if (s.currency && /^[A-Z0-9]{2,10}$/.test(s.symbol)) return { symbol: `${s.symbol.toUpperCase()}-${s.currency}` };
        return { reason: `No Yahoo symbol for crypto ${sym}` };
    }
    // Tadawul and Warsaw: the app's own Yahoo mapping
    const yahooNative = normalizeYahooSymbol(data || s.symbol);
    if (yahooNative) return { symbol: yahooNative };
    if (data.includes(':')) return { reason: `No Yahoo symbol for ${data}` };
    const plain = data || s.symbol.toUpperCase();
    const suffix = /^[A-Z0-9-]+\.([A-Z]{1,3})$/.exec(plain)?.[1];
    const usListed = calendarFor(s.exchange)?.id === 'US';
    // SAP.DE, VOD.L, 7203.T: an exchange suffix, unless the instrument is US-listed (then it is a share class)
    if (suffix && YAHOO_EXCHANGE_SUFFIXES.has(suffix) && !usListed) return { symbol: plain };
    // US share classes: BRK.B -> BRK-B
    if (/^[A-Z][A-Z0-9]{0,9}(\.[A-Z])?$/.test(plain) && (usListed || !s.exchange || s.exchange === '')) return { symbol: plain.replace('.', '-') };
    if (/^[A-Z][A-Z0-9]{0,9}$/.test(plain) && (s.currency === 'USD' || s.currency === null)) return { symbol: plain };
    return { reason: `No Yahoo symbol for ${plain}${s.exchange ? ` on ${s.exchange}` : ''}` };
}

export function resolveHistoryTarget(s: HistorySubject, preference: HistorySourcePreference = 'auto'): HistoryTarget {
    if (!HISTORY_TYPES.has(s.assetType)) {
        return { ok: false, reason: `Daily history analysis is not supported for ${s.assetType} instruments` };
    }
    const viaIbkr = (): HistoryTarget =>
        s.ibkrConid && s.assetType !== 'crypto'
            ? { ok: true, provider: 'ibkr', providerSymbol: `conid:${s.ibkrConid}`, conid: s.ibkrConid, expectedCurrency: s.currency }
            : { ok: false, reason: 'No IBKR contract id for this instrument (only synced IBKR holdings have one)' };
    const viaYahoo = (): HistoryTarget => {
        const y = yahooSymbolFor(s);
        return 'symbol' in y ? { ok: true, provider: 'yahoo', providerSymbol: y.symbol, expectedCurrency: s.currency } : { ok: false, reason: y.reason };
    };
    if (preference === 'ibkr') return viaIbkr();
    if (preference === 'yahoo') return viaYahoo();
    const y = viaYahoo();
    return y.ok ? y : (s.ibkrConid ? viaIbkr() : y);
}

export const providerOf = (t: HistoryTarget): HistoryProviderId | null => (t.ok ? t.provider : null);
