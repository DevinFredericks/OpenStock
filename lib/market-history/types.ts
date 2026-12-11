// Historical daily prices. Shared vocabulary for providers, the cache and the analysis engine.
// Safe to import anywhere (no I/O).

// One daily bar, dated in the exchange's local calendar (YYYY-MM-DD).
// Prices are split-adjusted and NOT dividend-adjusted (see `Adjustment`). `ac` is the provider's split- and
// dividend-adjusted close where it sends one (Yahoo), kept for total-return work; never mixed with `c`.
export type Bar = {
    d: string;
    o: number;
    h: number;
    l: number;
    c: number;
    v: number | null; // null = not reported (never 0 in its place)
    ac?: number | null;
};

export type HistoryProviderId = 'yahoo' | 'ibkr';

// How prices were adjusted. `split`: OHLC adjusted for splits only (Yahoo's OHLC, IBKR TRADES). Dividends are
// left in, so prices match what traded and what stops and plans are set against.
export type Adjustment = 'split';

export type SplitEvent = { d: string; ratio: number }; // ratio = new shares per old share (4 for a 4:1 split)
export type DividendEvent = { d: string; amount: number };

// What a provider returns for one request.
export type HistoryFetch = {
    provider: HistoryProviderId;
    providerSymbol: string;
    currency: string | null;
    exchangeName: string | null;
    exchangeTz: string | null;
    instrumentType: string | null; // provider's label: EQUITY, ETF, CRYPTOCURRENCY, ...
    adjustment: Adjustment;
    bars: Bar[]; // oldest first, one per date, no invented bars
    splits: SplitEvent[];
    dividends: DividendEvent[];
    lastPrice: number | null;
    lastPriceAt: string | null; // ISO
    demo?: boolean; // the IBKR service in mock mode: synthetic bars, labelled DEMO everywhere
};

export type HistoryRange = 'full' | 'recent'; // full = about two years; recent = about one month, for updates

export type FetchFailure = {
    kind: 'rate_limited' | 'unavailable' | 'not_found' | 'unsupported' | 'mismatch' | 'bad_data';
    message: string;
    retryAfterMs?: number;
};

export type ProviderResult = { ok: true; data: HistoryFetch } | { ok: false; error: FetchFailure };

// What the analysis engine is handed: the cached series plus where it came from and how fresh it is.
export type PriceHistory = {
    provider: HistoryProviderId;
    providerSymbol: string;
    currency: string | null;
    exchangeTz: string | null;
    adjustment: Adjustment;
    bars: Bar[]; // completed sessions only (an in-progress bar is excluded; see `partial`)
    partial: Bar | null; // today's bar while the session is open, used for the latest price only
    splits: SplitEvent[];
    dividends: DividendEvent[];
    fetchedAt: string | null;
    lastBarDate: string | null;
    expectedLastDate: string | null; // last completed session per the exchange calendar
    status: 'fresh' | 'stale' | 'unavailable';
    error: string | null;
    demo: boolean;
};

export const ADJUSTMENT_LABEL: Record<Adjustment, string> = {
    split: 'Split-adjusted, dividends not adjusted',
};

export const PROVIDER_LABEL: Record<HistoryProviderId, string> = {
    yahoo: 'Yahoo Finance (daily, unofficial endpoint)',
    ibkr: 'Interactive Brokers (TWS / Gateway, TRADES)',
};
