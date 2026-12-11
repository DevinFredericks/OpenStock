// Technical indicators on daily bars. Pure and deterministic: same input, same output, no clock, no I/O.
// Series are oldest first and aligned to the input: index i is the value as of bar i, null where the indicator
// does not have enough history yet. Nothing is extrapolated, interpolated or filled in.
//
// Methods (documented in ROADMAP.md, Phase 3, and checked in __tests__/indicators.test.ts against reference data):
//   SMA(n)      arithmetic mean of the last n closes.
//   EMA(n)      multiplier k = 2/(n+1); seeded with the SMA of the first n values (the usual charting convention).
//   RSI(n)      Wilder: first average gain/loss = simple mean of the first n changes, then
//               avg = (prev*(n-1) + current)/n; RSI = 100 - 100/(1+avgGain/avgLoss); 100 when avgLoss is 0.
//   MACD        EMA(12) - EMA(26); signal = EMA(9) of MACD (seeded from its first 9 values); histogram = MACD - signal.
//   ATR(n)      Wilder: true range = max(h-l, |h-prevClose|, |l-prevClose|) (h-l on the first bar);
//               first ATR = mean of the first n true ranges, then (prev*(n-1) + TR)/n.
//   HV(n)       sample standard deviation of n daily log returns, annualised by sqrt(252).

export type Series = (number | null)[];

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function sma(values: readonly number[], n: number): Series {
    const out: Series = new Array(values.length).fill(null);
    if (!Number.isInteger(n) || n < 1) return out;
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
        sum += values[i];
        if (i >= n) sum -= values[i - n];
        if (i >= n - 1) out[i] = sum / n;
    }
    return out;
}

// EMA over a series that may start with nulls (e.g. MACD before EMA(26) exists): seeded from the first n
// non-null values, which must be consecutive.
export function ema(values: readonly (number | null)[], n: number): Series {
    const out: Series = new Array(values.length).fill(null);
    if (!Number.isInteger(n) || n < 1) return out;
    const k = 2 / (n + 1);
    const start = values.findIndex(isNum);
    if (start < 0 || values.length - start < n) return out;
    let seed = 0;
    for (let i = start; i < start + n; i++) {
        const v = values[i];
        if (!isNum(v)) return out; // a gap inside the seed window: no EMA rather than a guessed one
        seed += v;
    }
    let prev = seed / n;
    out[start + n - 1] = prev;
    for (let i = start + n; i < values.length; i++) {
        const v = values[i];
        if (!isNum(v)) return out;
        prev = v * k + prev * (1 - k);
        out[i] = prev;
    }
    return out;
}

export function rsi(closes: readonly number[], n = 14): Series {
    const out: Series = new Array(closes.length).fill(null);
    if (closes.length <= n) return out;
    let gain = 0;
    let loss = 0;
    for (let i = 1; i <= n; i++) {
        const ch = closes[i] - closes[i - 1];
        if (ch > 0) gain += ch; else loss -= ch;
    }
    let avgG = gain / n;
    let avgL = loss / n;
    const value = () => (avgL === 0 ? (avgG === 0 ? 50 : 100) : 100 - 100 / (1 + avgG / avgL));
    out[n] = value();
    for (let i = n + 1; i < closes.length; i++) {
        const ch = closes[i] - closes[i - 1];
        avgG = (avgG * (n - 1) + Math.max(ch, 0)) / n;
        avgL = (avgL * (n - 1) + Math.max(-ch, 0)) / n;
        out[i] = value();
    }
    return out;
}

export function macd(closes: readonly number[], fast = 12, slow = 26, signal = 9): { macd: Series; signal: Series; histogram: Series } {
    const f = ema(closes, fast);
    const s = ema(closes, slow);
    const line: Series = closes.map((_, i) => (isNum(f[i]) && isNum(s[i]) ? f[i]! - s[i]! : null));
    const sig = ema(line, signal);
    return { macd: line, signal: sig, histogram: line.map((m, i) => (isNum(m) && isNum(sig[i]) ? m - sig[i]! : null)) };
}

export type OHLC = { h: number; l: number; c: number };

export function trueRange(bars: readonly OHLC[]): number[] {
    return bars.map((b, i) => (i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c))));
}

export function atr(bars: readonly OHLC[], n = 14): Series {
    const out: Series = new Array(bars.length).fill(null);
    if (bars.length < n) return out;
    const tr = trueRange(bars);
    let prev = tr.slice(0, n).reduce((a, b) => a + b, 0) / n;
    out[n - 1] = prev;
    for (let i = n; i < bars.length; i++) {
        prev = (prev * (n - 1) + tr[i]) / n;
        out[i] = prev;
    }
    return out;
}

// Annualised historical volatility from the last n log returns (sample standard deviation).
export function historicalVolatility(closes: readonly number[], n = 20): number | null {
    if (closes.length < n + 1) return null;
    const rets: number[] = [];
    for (let i = closes.length - n; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
    const mean = rets.reduce((a, b) => a + b, 0) / n;
    const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (n - 1);
    return Math.sqrt(variance) * Math.sqrt(252);
}

// Latest volume over the mean of the previous n sessions (the latest excluded). Needs n reported volumes before it.
export function relativeVolume(volumes: readonly (number | null)[], n = 20): number | null {
    if (volumes.length < n + 1) return null;
    const latest = volumes[volumes.length - 1];
    const prior = volumes.slice(volumes.length - 1 - n, volumes.length - 1);
    if (!isNum(latest) || prior.some((v) => !isNum(v))) return null;
    const avg = (prior as number[]).reduce((a, b) => a + b, 0) / n;
    return avg > 0 ? latest / avg : null;
}

// Fractional change of a series over `lookback` bars at its last point: (x[t] / x[t-lookback]) - 1.
export function slope(series: Series, lookback: number): number | null {
    const t = series.length - 1;
    if (t - lookback < 0) return null;
    const now = series[t];
    const then = series[t - lookback];
    return isNum(now) && isNum(then) && then !== 0 ? now / then - 1 : null;
}

export const last = <T>(xs: readonly T[]): T | undefined => xs[xs.length - 1];
export const lastNum = (xs: Series): number | null => {
    const v = xs[xs.length - 1];
    return isNum(v) ? v : null;
};
