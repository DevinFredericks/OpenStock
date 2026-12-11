// What each research source covers, costs and allows. Shown in AI settings; kept in code so it is versioned with
// the connectors that depend on it. Terms change: these were checked when the connectors were written (2026-12).

export type SourceInfo = { id: string; name: string; provides: string; coverage: string; cost: string; key: string | null; rateLimit: string; licensing: string; freshness: string };

export const RESEARCH_SOURCES: SourceInfo[] = [
    { id: 'sec', name: 'SEC EDGAR', provides: 'Filings (10-K, 10-Q, 8-K, proxy, ownership) and XBRL reported financials', coverage: 'US SEC registrants, including foreign filers of 20-F/40-F', cost: 'Free', key: 'SEC_USER_AGENT (optional; needed only for companies outside the bundled S&P 500 / Nasdaq-100 list)', rateLimit: 'Under 10 requests/second (paced to about 6)', licensing: 'US government public data', freshness: 'Filings within minutes; fundamentals cached 1 day' },
    { id: 'finnhub', name: 'Finnhub', provides: 'Company and market news, earnings calendar and estimates, company profile, computed metrics', coverage: 'Free tier: company news for North American companies (1 year); global profiles', cost: 'Free tier; paid plans for more coverage', key: 'FINNHUB_API_KEY (already used by the terminal)', rateLimit: '60 calls/minute (paced to about 55)', licensing: 'Personal, non-redistributable use on the free plan', freshness: 'News cached 2 hours; calendar 12 hours; metrics 1 day' },
    { id: 'fred', name: 'FRED (St. Louis Fed)', provides: 'Treasury yields, Fed balance sheet, reverse repo, credit spreads, financial conditions, dollar, inflation, unemployment', coverage: 'US macro series', cost: 'Free', key: null, rateLimit: 'Not published for CSV downloads; one request per series per 6 hours', licensing: 'Public; some series (e.g. ICE BofA spreads) carry their owner’s terms and short histories', freshness: 'Cached 6 hours; daily series lag one business day' },
    { id: 'treasury', name: 'US Treasury Fiscal Data', provides: 'Treasury General Account balance (Daily Treasury Statement)', coverage: 'US federal cash', cost: 'Free', key: null, rateLimit: 'Not published; one request per 6 hours', licensing: 'US government public data', freshness: 'One business day lag' },
    { id: 'yahoo', name: 'Yahoo Finance (unofficial)', provides: 'Daily bars for index ETFs, VIX, the dollar index, commodity futures, credit ETFs, crypto', coverage: 'Global listings and futures', cost: 'Free', key: null, rateLimit: 'Unofficial; shared pacing with Phase 3 history', licensing: 'Unofficial endpoint, personal use; may change without notice', freshness: 'Cached 1 hour' },
    { id: 'brave', name: 'Brave Search API (optional)', provides: 'Web search results (title, link, snippet)', coverage: 'General web', cost: 'Free tier with monthly quota; paid beyond', key: 'BRAVE_SEARCH_API_KEY', rateLimit: '1 request/second on the free tier', licensing: 'Results for display with attribution; no bulk storage', freshness: 'Cached 6 hours' },
    { id: 'tavily', name: 'Tavily (optional)', provides: 'Web and news search with extracted content', coverage: 'General web', cost: 'Free monthly credits; paid beyond', key: 'TAVILY_API_KEY', rateLimit: 'Per plan', licensing: 'Per Tavily terms', freshness: 'Cached 6 hours' },
    { id: 'ibkr', name: 'Interactive Brokers (read-only)', provides: 'Your positions, cash, orders and fills; optional historical bars', coverage: 'Your linked accounts', cost: 'Included with the account; market data subscriptions apply', key: 'IB Gateway / TWS session (never sent to AI providers)', rateLimit: 'IBKR pacing rules', licensing: 'Your own data', freshness: 'As of the last sync' },
];

export const NOT_COVERED = [
    'Investor-relations press releases outside 8-K filings (no free structured feed; 8-K exhibits and Finnhub news cover most material releases)',
    'Earnings call transcripts (paid sources only)',
    'Analyst ratings and price targets beyond Finnhub free-tier estimates',
    'Non-US company filings (no free structured equivalent of EDGAR)',
    'Options flow, short interest and fund holdings',
];
