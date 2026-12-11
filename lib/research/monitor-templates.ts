// Research monitor templates. Pure; safe in client components. A monitor is a saved theme: symbols and macro
// series to watch, thresholds that raise a finding, the sources it may use and an optional prompt. Templates are
// starting points: every field is editable, and nothing is enabled until the user turns it on.

export type MonitorThreshold = { id: string; label: string; source: 'market' | 'fred' | 'symbol'; series: string; metric: 'level' | 'change1m' | 'change3m' | 'drawdown'; op: '>' | '<'; value: number };

export type MonitorConfig = {
    templateKey: string | null;
    name: string;
    description: string;
    symbols: string[]; // instruments to evaluate (Yahoo symbols)
    macroSeries: string[]; // FRED ids and market series keys
    keywords: string[]; // for discovery and news filtering
    thresholds: MonitorThreshold[];
    sources: { news: boolean; filings: boolean; web: boolean };
    prompt: string; // extra instruction for the monitor summary (optional)
    schedule: 'with_briefings' | 'daily' | 'weekly' | 'manual';
    alerts: { email: boolean; desktop: boolean };
};

export const MONITOR_TEMPLATES: MonitorConfig[] = [
    {
        templateKey: 'fed_liquidity', name: 'Fed Liquidity & Credit', description: 'Fed balance sheet, reverse repo, Treasury cash, credit spreads, financial conditions and the curve.',
        symbols: ['HYG', 'LQD', 'TLT'], macroSeries: ['WALCL', 'RRPONTSYD', 'BAMLH0A0HYM2', 'NFCI', 'DGS10', 'DGS2', 'DGS3MO', 'SOFR'], keywords: ['Federal Reserve', 'liquidity', 'credit'],
        thresholds: [
            { id: 'hy_wide', label: 'High-yield spread above 5pp', source: 'fred', series: 'BAMLH0A0HYM2', metric: 'level', op: '>', value: 5 },
            { id: 'hy_widening', label: 'High-yield spread up 0.5pp in a month', source: 'fred', series: 'BAMLH0A0HYM2', metric: 'change1m', op: '>', value: 0.5 },
            { id: 'nfci_tight', label: 'Financial conditions tighter than average', source: 'fred', series: 'NFCI', metric: 'level', op: '>', value: 0 },
        ],
        sources: { news: true, filings: false, web: false }, prompt: '', schedule: 'with_briefings', alerts: { email: false, desktop: false },
    },
    {
        templateKey: 'commodities_metals', name: 'Commodities & Precious Metals', description: 'Gold, silver, copper, oil and natural gas against the dollar and real yields.',
        symbols: ['GC=F', 'SI=F', 'HG=F', 'CL=F', 'NG=F', 'GLD', 'SLV', 'GDX'], macroSeries: ['DTWEXBGS', 'T10YIE', 'DGS10'], keywords: ['Gold', 'Silver', 'Copper', 'Metals & Mining', 'Oil'],
        thresholds: [
            { id: 'gold_3m', label: 'Gold up more than 10% in 3 months', source: 'market', series: 'GC=F', metric: 'change3m', op: '>', value: 0.1 },
            { id: 'oil_drop', label: 'Oil down more than 15% in a month', source: 'market', series: 'CL=F', metric: 'change1m', op: '<', value: -0.15 },
        ],
        sources: { news: true, filings: false, web: false }, prompt: '', schedule: 'with_briefings', alerts: { email: false, desktop: false },
    },
    {
        templateKey: 'crypto', name: 'Crypto', description: 'Bitcoin and Ether trend and drawdowns, with liquidity as context. Runs at weekends too.',
        symbols: ['BTC-USD', 'ETH-USD', 'SOL-USD'], macroSeries: ['WALCL', 'DTWEXBGS'], keywords: ['Bitcoin', 'Ethereum', 'crypto'],
        thresholds: [{ id: 'btc_dd', label: 'Bitcoin more than 25% below its 52-week high', source: 'symbol', series: 'BTC-USD', metric: 'drawdown', op: '<', value: -0.25 }],
        sources: { news: true, filings: false, web: false }, prompt: '', schedule: 'with_briefings', alerts: { email: false, desktop: false },
    },
    {
        templateKey: 'ai_semis', name: 'AI & Semiconductor Infrastructure', description: 'Chips, equipment, networking, data centres and power for AI workloads.',
        symbols: ['SMH', 'NVDA', 'AVGO', 'AMD', 'TSM', 'ASML', 'MU', 'ANET', 'VRT', 'ETN'], macroSeries: [], keywords: ['Semiconductor', 'Semiconductors', 'Semiconductor Materials & Equipment', 'Communications Equipment', 'Electrical Components'],
        thresholds: [{ id: 'smh_trend', label: 'SMH more than 15% below its 52-week high', source: 'symbol', series: 'SMH', metric: 'drawdown', op: '<', value: -0.15 }],
        sources: { news: true, filings: true, web: false }, prompt: '', schedule: 'with_briefings', alerts: { email: false, desktop: false },
    },
    {
        templateKey: 'quantum', name: 'Quantum Computing', description: 'Listed quantum-computing companies and the large platforms investing in it. Highly speculative names: size accordingly.',
        symbols: ['IONQ', 'RGTI', 'QBTS', 'IBM', 'GOOGL', 'HON'], macroSeries: [], keywords: ['quantum'],
        thresholds: [{ id: 'ionq_dd', label: 'IONQ more than 40% below its 52-week high', source: 'symbol', series: 'IONQ', metric: 'drawdown', op: '<', value: -0.4 }],
        sources: { news: true, filings: true, web: false }, prompt: '', schedule: 'weekly', alerts: { email: false, desktop: false },
    },
    {
        templateKey: 'general_equity', name: 'General Equity', description: 'Broad market trend, breadth, volatility and sector leadership.',
        symbols: ['SPY', 'RSP', 'QQQ', 'IWM', 'XLK', 'XLF', 'XLE', 'XLV', 'XLI', 'XLY'], macroSeries: [], keywords: [],
        thresholds: [
            { id: 'vix_high', label: 'VIX above 25', source: 'market', series: '^VIX', metric: 'level', op: '>', value: 25 },
            { id: 'spy_dd', label: 'S&P 500 more than 10% below its high', source: 'symbol', series: 'SPY', metric: 'drawdown', op: '<', value: -0.1 },
        ],
        sources: { news: true, filings: false, web: false }, prompt: '', schedule: 'with_briefings', alerts: { email: false, desktop: false },
    },
];

export function evaluateThreshold(t: MonitorThreshold, value: number | null): { hit: boolean; value: number | null } {
    if (value === null || !Number.isFinite(value)) return { hit: false, value: null };
    return { hit: t.op === '>' ? value > t.value : value < t.value, value };
}
