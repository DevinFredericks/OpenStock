// Support and resistance from swing points. Pure and reproducible: no fitting, no randomness, no judgement.
//
// Method:
//   1. Over the last `lookback` completed bars, a bar is a swing high if its high is the highest of the `k` bars on
//      each side (strictly above the bars before it, at least equal to those after; the first of equal highs
//      wins). Swing lows mirror this on lows. The newest k bars cannot be confirmed and are ignored.
//   2. Swing prices within `tolerance` of each other are grouped (single-linkage on sorted prices). The tolerance is
//      0.75 x ATR(14) at the latest bar, or 1.5% of the latest close when ATR is unavailable.
//   3. A level's price is the mean of its swings; its strength is the number of swings (touches).
//   4. Levels below the latest close are supports, above are resistances, nearest first.

import type { Bar } from '@/lib/market-history/types';

export type Level = { price: number; touches: number; lastTouch: string; kind: 'support' | 'resistance'; distance: number };

export type LevelParams = { lookback: number; k: number; atrMultiple: number; fallbackPct: number; maxLevels: number };
export const DEFAULT_LEVEL_PARAMS: LevelParams = { lookback: 250, k: 5, atrMultiple: 0.75, fallbackPct: 0.015, maxLevels: 3 };

type Swing = { price: number; d: string };

export function swingPoints(bars: readonly Bar[], k: number): { highs: Swing[]; lows: Swing[] } {
    const highs: Swing[] = [];
    const lows: Swing[] = [];
    for (let i = k; i < bars.length - k; i++) {
        let isHigh = true;
        let isLow = true;
        for (let j = i - k; j <= i + k && (isHigh || isLow); j++) {
            if (j === i) continue;
            if (j < i ? bars[j].h >= bars[i].h : bars[j].h > bars[i].h) isHigh = false;
            if (j < i ? bars[j].l <= bars[i].l : bars[j].l < bars[i].l) isLow = false;
        }
        if (isHigh) highs.push({ price: bars[i].h, d: bars[i].d });
        if (isLow) lows.push({ price: bars[i].l, d: bars[i].d });
    }
    return { highs, lows };
}

export function clusterLevels(swings: Swing[], tolerance: number): { price: number; touches: number; lastTouch: string }[] {
    const sorted = [...swings].sort((a, b) => a.price - b.price);
    const groups: Swing[][] = [];
    for (const s of sorted) {
        const g = groups[groups.length - 1];
        if (g && s.price - g[g.length - 1].price <= tolerance) g.push(s);
        else groups.push([s]);
    }
    return groups.map((g) => ({
        price: g.reduce((a, s) => a + s.price, 0) / g.length,
        touches: g.length,
        lastTouch: g.reduce((a, s) => (s.d > a ? s.d : a), ''),
    }));
}

export function supportResistance(bars: readonly Bar[], atrLatest: number | null, params: LevelParams = DEFAULT_LEVEL_PARAMS): { supports: Level[]; resistances: Level[]; tolerance: number | null; reason?: string } {
    if (bars.length < 2 * params.k + 1) return { supports: [], resistances: [], tolerance: null, reason: `needs at least ${2 * params.k + 1} bars` };
    const window = bars.slice(-params.lookback);
    const close = window[window.length - 1].c;
    const tolerance = atrLatest !== null && atrLatest > 0 ? params.atrMultiple * atrLatest : params.fallbackPct * close;
    const { highs, lows } = swingPoints(window, params.k);
    const levels = clusterLevels([...highs, ...lows], tolerance);
    const withSide = levels.map((l) => ({ ...l, kind: (l.price < close ? 'support' : 'resistance') as Level['kind'], distance: (l.price - close) / close }));
    return {
        supports: withSide.filter((l) => l.kind === 'support').sort((a, b) => b.price - a.price).slice(0, params.maxLevels),
        resistances: withSide.filter((l) => l.kind === 'resistance').sort((a, b) => a.price - b.price).slice(0, params.maxLevels),
        tolerance,
    };
}
