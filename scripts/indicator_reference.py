"""Independent reference values for the technical indicators in lib/analysis/indicators.ts.

Written separately from the TypeScript, from the textbook definitions, with Python's standard library only and a
deliberately different arithmetic path (each window summed directly with math.fsum, no running sums). The test
in __tests__/indicators.test.ts checks the TypeScript against these numbers. Two independent implementations
agreeing to 1e-9 is a strong check of the code; it is a cross-check, not an external standard.

Usage (from the repo root):
    python3 scripts/indicator_reference.py __tests__/fixtures/aapl-daily.json __tests__/fixtures/aapl-reference.json
"""

import json
import math
import sys


def sma(xs, n, i):
    return math.fsum(xs[i - n + 1 : i + 1]) / n if i >= n - 1 else None


def ema_series(xs, n):
    """EMA seeded with the SMA of the first n values; None before that."""
    out = [None] * len(xs)
    start = next((j for j, v in enumerate(xs) if v is not None), None)
    if start is None or len(xs) - start < n:
        return out
    k = 2.0 / (n + 1)
    prev = math.fsum(xs[start : start + n]) / n
    out[start + n - 1] = prev
    for j in range(start + n, len(xs)):
        prev = (xs[j] - prev) * k + prev  # algebraically equal to v*k + prev*(1-k)
        out[j] = prev
    return out


def rsi_series(closes, n=14):
    out = [None] * len(closes)
    changes = [closes[j] - closes[j - 1] for j in range(1, len(closes))]
    gains = [max(c, 0.0) for c in changes]
    losses = [max(-c, 0.0) for c in changes]
    if len(changes) < n:
        return out
    ag = math.fsum(gains[:n]) / n
    al = math.fsum(losses[:n]) / n
    def value():
        if al == 0:
            return 50.0 if ag == 0 else 100.0
        return 100.0 - 100.0 / (1.0 + ag / al)
    out[n] = value()
    for j in range(n, len(changes)):
        ag = (ag * (n - 1) + gains[j]) / n
        al = (al * (n - 1) + losses[j]) / n
        out[j + 1] = value()
    return out


def atr_series(bars, n=14):
    tr = []
    for j, b in enumerate(bars):
        if j == 0:
            tr.append(b["h"] - b["l"])
        else:
            pc = bars[j - 1]["c"]
            tr.append(max(b["h"] - b["l"], abs(b["h"] - pc), abs(b["l"] - pc)))
    out = [None] * len(bars)
    if len(bars) < n:
        return out
    prev = math.fsum(tr[:n]) / n
    out[n - 1] = prev
    for j in range(n, len(bars)):
        prev = (prev * (n - 1) + tr[j]) / n
        out[j] = prev
    return out


def hv(closes, n):
    rets = [math.log(closes[j] / closes[j - 1]) for j in range(len(closes) - n, len(closes))]
    mean = math.fsum(rets) / n
    var = math.fsum((r - mean) ** 2 for r in rets) / (n - 1)
    return math.sqrt(var) * math.sqrt(252)


def tail(xs, k=5):
    return xs[-k:]


def main(src, dst):
    data = json.load(open(src))
    bars = data["bars"]
    closes = [b["c"] for b in bars]
    last = len(closes) - 1
    e12, e26 = ema_series(closes, 12), ema_series(closes, 26)
    macd = [a - b if a is not None and b is not None else None for a, b in zip(e12, e26)]
    sig = ema_series(macd, 9)
    hist = [m - s if m is not None and s is not None else None for m, s in zip(macd, sig)]
    ref = {
        "generatedBy": "scripts/indicator_reference.py (Python stdlib, independent of the TypeScript)",
        "bars": len(bars),
        "lastDate": bars[-1]["d"],
        "sma20": [sma(closes, 20, i) for i in range(last - 4, last + 1)],
        "sma50": [sma(closes, 50, i) for i in range(last - 4, last + 1)],
        "sma200": [sma(closes, 200, i) for i in range(last - 4, last + 1)],
        "ema12": tail(e12), "ema26": tail(e26), "ema50": tail(ema_series(closes, 50)),
        "rsi14": tail(rsi_series(closes, 14)),
        "rsi14_first": rsi_series(closes, 14)[14],
        "macd": tail(macd), "signal": tail(sig), "histogram": tail(hist),
        "atr14": tail(atr_series(bars, 14)),
        "hv20": hv(closes, 20), "hv60": hv(closes, 60),
    }
    json.dump(ref, open(dst, "w"), indent=1)
    print(f"wrote {dst}: {len(bars)} bars to {bars[-1]['d']}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
