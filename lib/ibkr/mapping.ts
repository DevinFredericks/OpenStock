// IBKR contract -> terminal instrument identity. Pure. Matching uses the IBKR conid first; this only decides
// what a new instrument looks like and which quote symbol (if any) the app's own feeds can price it under.

import type { AssetType } from '@/lib/terminal/types';
import type { IbContract } from '@/lib/ibkr/snapshot';

const US_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'ARCA', 'AMEX', 'BATS', 'NYSEARCA', 'NYSENAT', 'IEX', 'PINK', 'BEX', 'ISLAND']);

// IBKR listing exchange -> Finnhub/Yahoo suffix for international equities.
const SUFFIX: Record<string, string> = {
    IBIS: 'DE', IBIS2: 'DE', FWB: 'F', FWB2: 'F', GETTEX: 'DE', LSE: 'L', LSEETF: 'L', TSE: 'TO', VENTURE: 'V',
    SEHK: 'HK', ASX: 'AX', AEB: 'AS', SBF: 'PA', ENEXT_BE: 'BR', BVME: 'MI', BM: 'MC', SFB: 'ST', EBS: 'SW',
    VSE: 'VI', OSE: 'OL', CPH: 'CO', HEX: 'HE', NSE: 'NS', TSEJ: 'T', SGX: 'SI', WSE: 'WA', TADAWUL: 'SR',
};

export function assetTypeOf(c: Pick<IbContract, 'secType' | 'stockType'>): AssetType {
    switch ((c.secType ?? '').toUpperCase()) {
        case 'STK': return (c.stockType ?? '').toUpperCase() === 'ETF' ? 'etf' : 'stock';
        case 'OPT':
        case 'FOP': return 'option';
        case 'FUT': return 'future';
        case 'CASH': return 'forex';
        case 'CRYPTO': return 'crypto';
        case 'BOND':
        case 'BILL': return 'bond';
        case 'FUND': return 'fund';
        default: return 'other';
    }
}

export type InstrumentIdentity = {
    assetType: AssetType;
    symbol: string;
    exchange: string;
    currency: string;
    name: string;
    multiplier: number;
    dataSymbol: string | null;
    ibkrConid: number | null;
    sector: string | null;
};

export function instrumentFromContract(c: IbContract): InstrumentIdentity | null {
    const currency = (c.currency ?? '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return null;
    const assetType = assetTypeOf(c);
    const derivative = assetType === 'option' || assetType === 'future';
    const symbol = ((derivative ? c.localSymbol : null) ?? c.symbol ?? c.localSymbol ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
    if (!symbol) return null;
    const exchange = (c.primaryExchange || c.exchange || 'SMART').toUpperCase().slice(0, 20);

    let dataSymbol: string | null = null;
    if (assetType === 'stock' || assetType === 'etf') {
        const base = (c.symbol ?? '').trim().toUpperCase().replace(/\s+/g, '.');
        if (currency === 'USD' && US_EXCHANGES.has(exchange)) dataSymbol = base;
        else if (SUFFIX[exchange]) dataSymbol = `${base}.${SUFFIX[exchange]}`;
    }
    return {
        assetType,
        symbol: symbol.slice(0, 40),
        exchange,
        currency,
        name: c.longName ?? '',
        multiplier: c.multiplier > 0 ? c.multiplier : 1,
        dataSymbol,
        ibkrConid: c.conid,
        sector: c.industry ?? null,
    };
}
