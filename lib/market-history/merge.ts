// Incremental updates of a cached daily series. Pure.
//
// An update fetches about a month and merges it in. Overlapping bars must agree with what is stored: if any close
// differs by more than `tolerance` (default 0.5%), the provider has re-adjusted its history (a split, a
// correction) and the stored series is on a different price scale, so the whole series must be fetched again
// rather than spliced. A split dated inside the stored range forces the same.

import type { Bar, SplitEvent } from '@/lib/market-history/types';

export type MergeOutcome =
    | { action: 'merged'; bars: Bar[]; added: number; revised: number }
    | { action: 'refetch_full'; reason: string };

// The newest one or two bars are allowed to change (the session in progress, late prints and corrections)
const MUTABLE_TAIL = 2;

export function mergeRecent(stored: Bar[], recent: Bar[], newSplits: SplitEvent[], tolerance = 0.005): MergeOutcome {
    if (!stored.length) return { action: 'refetch_full', reason: 'nothing stored yet' };
    if (!recent.length) return { action: 'merged', bars: stored, added: 0, revised: 0 };
    const first = stored[0].d;
    const lastStored = stored[stored.length - 1].d;
    const split = newSplits.find((s) => s.d > first && s.d <= lastStored);
    if (split) return { action: 'refetch_full', reason: `split ${split.ratio}:1 on ${split.d} inside the stored range` };

    const byDate = new Map(stored.map((b) => [b.d, b]));
    const stableUntil = stored.length > MUTABLE_TAIL ? stored[stored.length - 1 - MUTABLE_TAIL].d : '';
    for (const b of recent) {
        const old = byDate.get(b.d);
        if (old && b.d <= stableUntil && Math.abs(b.c - old.c) / old.c > tolerance) {
            return { action: 'refetch_full', reason: `stored close on ${b.d} (${old.c}) differs from the provider's (${b.c}): history re-adjusted` };
        }
    }
    // A gap between the stored series and the recent window would leave missing days: fetch everything instead
    if (recent[0].d > lastStored && stored.length && !recent.some((b) => b.d <= lastStored)) {
        return { action: 'refetch_full', reason: 'update window does not overlap the stored series' };
    }
    let added = 0;
    let revised = 0;
    for (const b of recent) {
        const old = byDate.get(b.d);
        if (!old) added++;
        else if (old.c !== b.c || old.h !== b.h || old.l !== b.l || old.o !== b.o || old.v !== b.v) revised++;
        byDate.set(b.d, b);
    }
    const bars = [...byDate.values()].sort((x, y) => (x.d < y.d ? -1 : 1));
    return { action: 'merged', bars, added, revised };
}

// Keeps the newest `max` bars (about 10 years at the default), so a document never grows without bound.
export const trimBars = (bars: Bar[], max = 2600) => (bars.length > max ? bars.slice(bars.length - max) : bars);
