// Shared vocabulary for the terminal. Safe to import from client components (no I/O, no secrets).

export const ASSET_TYPES = ['stock', 'etf', 'fund', 'bond', 'option', 'future', 'crypto', 'forex', 'other'] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

export const ASSET_TYPE_LABELS: Record<AssetType, string> = {
    stock: 'Stock',
    etf: 'ETF',
    fund: 'Fund',
    bond: 'Bond',
    option: 'Option',
    future: 'Future',
    crypto: 'Crypto',
    forex: 'Forex',
    other: 'Other',
};

export const PLAN_STATUSES = ['idea', 'watching', 'ready', 'active', 'closed', 'invalidated'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
    idea: 'Idea',
    watching: 'Watching',
    ready: 'Ready to enter',
    active: 'Active',
    closed: 'Closed',
    invalidated: 'Invalidated',
};

export const TIMEFRAMES = ['intraday', 'swing', 'position', 'long_term'] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export const TIMEFRAME_LABELS: Record<Timeframe, string> = {
    intraday: 'Intraday',
    swing: 'Swing (days–weeks)',
    position: 'Position (weeks–months)',
    long_term: 'Long term (years)',
};

export type Direction = 'long' | 'short';

// How trustworthy a number is right now. Shown next to every price.
export type DataStatus = 'realtime' | 'delayed' | 'stale' | 'unavailable';

export type PriceSource = 'finnhub' | 'yahoo' | 'manual' | 'ibkr' | 'none';

export type PricePoint = {
    price: number | null;
    changePercent: number | null;
    asOf: string | null; // ISO time of the last trade or mark
    source: PriceSource;
    status: DataStatus;
};

// ISO 4217: three capital letters. Checked on every write.
export const CURRENCY_PATTERN = /^[A-Z]{3}$/;
export const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'HKD', 'SGD', 'SEK', 'NOK', 'DKK', 'PLN', 'INR', 'SAR'] as const;
