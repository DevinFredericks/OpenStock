// Watchlist plan columns. Client-safe. Order here is the order in the table.

export const WATCHLIST_COLUMNS = [
    { id: 'price', label: 'Price' },
    { id: 'changePercent', label: 'Day %' },
    { id: 'entry', label: 'Planned entry' },
    { id: 'distanceToEntry', label: 'To entry' },
    { id: 'stop', label: 'Planned stop' },
    { id: 'target', label: 'Target' },
    { id: 'rewardRisk', label: 'R:R' },
    { id: 'timeframe', label: 'Timeframe' },
    { id: 'thesis', label: 'Thesis' },
    { id: 'status', label: 'Status' },
    { id: 'lastAnalysis', label: 'Last analysis' },
] as const;

export type WatchlistColumnId = (typeof WATCHLIST_COLUMNS)[number]['id'];

export const DEFAULT_WATCHLIST_COLUMNS: WatchlistColumnId[] = ['price', 'changePercent', 'entry', 'distanceToEntry', 'stop', 'target', 'rewardRisk', 'status'];

const IDS = new Set<string>(WATCHLIST_COLUMNS.map((c) => c.id));

// Keeps known ids in table order; unknown or duplicate ids are dropped.
export function normalizeColumns(input: unknown): WatchlistColumnId[] {
    if (!Array.isArray(input)) return DEFAULT_WATCHLIST_COLUMNS;
    const wanted = new Set(input.filter((x): x is string => typeof x === 'string' && IDS.has(x)));
    return WATCHLIST_COLUMNS.map((c) => c.id).filter((id) => wanted.has(id));
}

// A plan as the watchlist needs it, joined by dataSymbol.
export type WatchlistPlan = {
    id: string;
    status: string;
    entryLow: number | null;
    entryHigh: number | null;
    stopLoss: number | null;
    target: number | null;
    timeframe: string | null;
    thesis: string | null;
    lastAnalysisAt: string | null;
};
