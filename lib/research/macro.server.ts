// Gathers macro, liquidity, credit, commodity and market-breadth evidence and classifies the regime.

import { fredSeries, asOf, type Observation } from '@/lib/research/connectors/fred';
import { tgaBalance } from '@/lib/research/connectors/treasury';
import { marketSeries, type MarketSymbol } from '@/lib/research/connectors/markets';
import { makeEvidence, mergeSets, type Evidence, type EvidenceSet } from '@/lib/research/evidence';
import { classifyRegime, type Regime, type RegimeInputs } from '@/lib/research/regime';

const MACRO_MARKETS: MarketSymbol[] = ['SPY', 'RSP', 'QQQ', 'IWM', '^VIX', 'DX-Y.NYB', 'HYG', 'TLT', 'GC=F', 'SI=F', 'CL=F', 'HG=F', 'BTC-USD'];

const back = (d: string, days: number) => new Date(Date.parse(d) - days * 86_400_000).toISOString().slice(0, 10);

// Net liquidity = Fed assets − TGA − reverse repo (all USD millions), at the latest Fed balance-sheet date.
export function netLiquidity(walcl: Observation[] | undefined, tga: Observation[] | null, rrp: Observation[] | undefined): { latest: number; date: string; change3m: number | null } | null {
    if (!walcl?.length || !tga?.length || !rrp?.length) return null;
    const at = (d: string) => {
        const w = asOf(walcl, d), t = asOf(tga, d), r = asOf(rrp, d);
        return w && t && r ? w.v - t.v - r.v * 1000 : null;
    };
    const d = walcl[walcl.length - 1].d;
    const now = at(d);
    if (now === null) return null;
    const then = at(back(d, 91));
    return { latest: now, date: d, change3m: then === null ? null : now - then };
}

export type MacroBundle = EvidenceSet & { regime: Regime; regimeEvidence: Evidence; inputs: RegimeInputs };

export async function gatherMacro(o: { now?: Date; force?: boolean } = {}): Promise<MacroBundle> {
    const now = o.now ?? new Date();
    const [fred, tga, mk] = await Promise.all([
        fredSeries(['DGS10', 'DGS2', 'DGS3MO', 'WALCL', 'RRPONTSYD', 'BAMLH0A0HYM2', 'NFCI', 'DTWEXBGS', 'T10YIE'], { now, force: o.force }),
        tgaBalance({ now, force: o.force }),
        marketSeries(MACRO_MARKETS, { now, force: o.force }),
    ]);
    const last = (id: keyof typeof fred.series) => { const s = fred.series[id]; return s?.length ? s[s.length - 1] : null; };
    const chg = (id: keyof typeof fred.series, days: number) => { const s = fred.series[id]; const l = last(id); if (!s || !l) return null; const p = asOf(s, back(l.d, days)); return p ? l.v - p.v : null; };
    const spread = (a: keyof typeof fred.series, b: keyof typeof fred.series) => { const x = last(a), y = last(b); return x && y ? +(x.v - y.v).toFixed(3) : null; };
    const spy = mk.stats.SPY, rsp = mk.stats.RSP;
    const nl = netLiquidity(fred.series.WALCL, tga.series, fred.series.RRPONTSYD);
    const dollar = fred.series.DTWEXBGS;
    const dollarLast = last('DTWEXBGS');
    const dollarPrev = dollar && dollarLast ? asOf(dollar, back(dollarLast.d, 91)) : null;
    const inputs: RegimeInputs = {
        spyAbove200: spy?.above200 ?? null,
        spyChange3m: spy?.change3m ?? null,
        breadthRelative3m: spy?.change3m != null && rsp?.change3m != null ? +(rsp.change3m - spy.change3m).toFixed(4) : null,
        vix: mk.stats['^VIX']?.last ?? null,
        hySpread: last('BAMLH0A0HYM2')?.v ?? null,
        hySpreadChange1m: chg('BAMLH0A0HYM2', 30),
        nfci: last('NFCI')?.v ?? null,
        curve10y2y: spread('DGS10', 'DGS2'),
        curve10y3m: spread('DGS10', 'DGS3MO'),
        netLiquidityChange3m: nl?.change3m ?? null,
        dollarChange3m: dollarLast && dollarPrev ? +(dollarLast.v / dollarPrev.v - 1).toFixed(4) : null,
    };
    const regime = classifyRegime(inputs);
    const sources = [...fred.items, ...tga.items, ...mk.items];
    const regimeEvidence = makeEvidence({
        key: `regime:${regime.version}:${now.toISOString().slice(0, 10)}:${regime.label}`, kind: 'macro', title: `Market regime (rules ${regime.version}): ${regime.description}`,
        publisher: 'Market Wizards Terminal (computed from the cited series)', url: null, publishedAt: null, eventDate: now.toISOString().slice(0, 10), retrievedAt: now.toISOString(),
        cache: sources.some((s) => s.cache === 'stale') ? 'stale' : sources.every((s) => s.cache === 'cached') ? 'cached' : 'fresh', structured: true,
        data: { ...regime, netLiquidity: nl, derivedFrom: sources.map((s) => s.id) } as unknown as Record<string, unknown>, excerpt: null,
    });
    const merged = mergeSets(fred, tga, mk);
    if (!nl) merged.gaps.push({ source: 'Terminal', topic: 'net liquidity', reason: 'needs the Fed balance sheet, TGA and reverse repo series' });
    return { ...merged, items: [regimeEvidence, ...merged.items], regime, regimeEvidence, inputs };
}
