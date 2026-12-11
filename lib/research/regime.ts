// Market regime from published indicators with fixed, visible thresholds. The model may interpret it but cannot
// change it. Every rule records its inputs, so the label can be checked. Missing inputs lower coverage; they are
// never guessed.

export const REGIME_LABELS = {
    risk_on: 'Risk-on: broad uptrend, calm volatility, benign credit',
    narrow_uptrend: 'Narrow uptrend: index above trend but breadth deteriorating',
    mixed: 'Mixed: signals disagree',
    correction: 'Correction: index below its long-term trend without credit stress',
    risk_off: 'Risk-off: stress in volatility or credit',
    insufficient: 'Insufficient data to classify',
} as const;
export type RegimeLabel = keyof typeof REGIME_LABELS;

export type RegimeInputs = {
    spyAbove200: boolean | null;
    spyChange3m: number | null;
    breadthRelative3m: number | null; // RSP 3m return − SPY 3m return
    vix: number | null;
    hySpread: number | null; // percentage points
    hySpreadChange1m: number | null;
    nfci: number | null;
    curve10y2y: number | null; // percentage points
    curve10y3m: number | null;
    netLiquidityChange3m: number | null; // USD millions: Δ(Fed assets − TGA − reverse repo)
    dollarChange3m: number | null;
};

export type RegimeComponent = { id: string; label: string; state: string; inputs: Record<string, number | boolean | null>; rule: string };

export type Regime = { label: RegimeLabel; description: string; components: RegimeComponent[]; rulesFired: string[]; coverage: { available: number; total: number }; missing: string[]; version: string };

export const REGIME_VERSION = 'regime-1';
export const THRESHOLDS = { vixElevated: 20, vixStress: 30, hyBenign: 4.5, hyStress: 6, hyWidening1m: 0.75, breadthWeak: -0.03, nfciTight: 0, liquidityMove: 100_000 } as const;

export function classifyRegime(i: RegimeInputs): Regime {
    const T = THRESHOLDS;
    const fields = Object.keys(i) as (keyof RegimeInputs)[];
    const missing = fields.filter((k) => i[k] === null);
    const components: RegimeComponent[] = [];
    const comp = (id: string, label: string, state: string, inputs: Record<string, number | boolean | null>, rule: string) => components.push({ id, label, state, inputs, rule });

    comp('trend', 'Trend', i.spyAbove200 === null ? 'unknown' : i.spyAbove200 ? 'up' : 'down', { spyAbove200: i.spyAbove200, spyChange3m: i.spyChange3m }, 'SPY close vs its 200-day average');
    comp('breadth', 'Breadth', i.breadthRelative3m === null ? 'unknown' : i.breadthRelative3m < T.breadthWeak ? 'narrowing' : 'healthy', { breadthRelative3m: i.breadthRelative3m }, `equal-weight minus cap-weight 3-month return; narrowing below ${T.breadthWeak * 100}%`);
    comp('volatility', 'Volatility', i.vix === null ? 'unknown' : i.vix >= T.vixStress ? 'stressed' : i.vix >= T.vixElevated ? 'elevated' : 'calm', { vix: i.vix }, `VIX: elevated from ${T.vixElevated}, stressed from ${T.vixStress}`);
    const credStress = i.hySpread !== null && (i.hySpread >= T.hyStress || (i.hySpreadChange1m !== null && i.hySpreadChange1m >= T.hyWidening1m));
    comp('credit', 'Credit', i.hySpread === null ? 'unknown' : credStress ? 'stressed' : i.hySpread <= T.hyBenign ? 'benign' : 'watchful', { hySpread: i.hySpread, hySpreadChange1m: i.hySpreadChange1m }, `HY spread: benign to ${T.hyBenign}pp, stressed from ${T.hyStress}pp or a ${T.hyWidening1m}pp widening in a month`);
    comp('conditions', 'Financial conditions', i.nfci === null ? 'unknown' : i.nfci > T.nfciTight ? 'tighter than average' : 'looser than average', { nfci: i.nfci }, 'Chicago Fed NFCI above 0 = tighter than average');
    comp('liquidity', 'Liquidity', i.netLiquidityChange3m === null ? 'unknown' : i.netLiquidityChange3m > T.liquidityMove ? 'expanding' : i.netLiquidityChange3m < -T.liquidityMove ? 'contracting' : 'flat', { netLiquidityChange3m: i.netLiquidityChange3m }, `Fed assets − TGA − reverse repo, 3-month change beyond ±$${T.liquidityMove / 1000}bn`);
    comp('curve', 'Yield curve', i.curve10y2y === null && i.curve10y3m === null ? 'unknown' : (i.curve10y3m ?? i.curve10y2y)! < 0 ? 'inverted' : 'positive', { curve10y2y: i.curve10y2y, curve10y3m: i.curve10y3m }, '10y minus 3m (or 2y) Treasury yield');
    comp('dollar', 'Dollar', i.dollarChange3m === null ? 'unknown' : i.dollarChange3m > 0.03 ? 'strengthening' : i.dollarChange3m < -0.03 ? 'weakening' : 'stable', { dollarChange3m: i.dollarChange3m }, 'trade-weighted dollar 3-month change beyond ±3%');

    const available = fields.length - missing.length;
    const fired: string[] = [];
    let label: RegimeLabel;
    const core = [i.spyAbove200, i.vix, i.hySpread];
    if (core.filter((x) => x !== null).length < 2) { label = 'insufficient'; fired.push('fewer than two of trend, VIX and HY spread available'); }
    else if ((i.vix !== null && i.vix >= T.vixStress) || credStress) { label = 'risk_off'; fired.push(i.vix !== null && i.vix >= T.vixStress ? `VIX ${i.vix} ≥ ${T.vixStress}` : `HY spread stress (${i.hySpread}pp, 1m change ${i.hySpreadChange1m ?? 'n/a'})`); }
    else if (i.spyAbove200 === false) { label = 'correction'; fired.push('SPY below its 200-day average, no volatility or credit stress'); }
    else if (i.spyAbove200 && i.breadthRelative3m !== null && i.breadthRelative3m < T.breadthWeak) { label = 'narrow_uptrend'; fired.push(`SPY above trend but equal weight lagging by ${(i.breadthRelative3m * 100).toFixed(1)}% over 3 months`); }
    else if (i.spyAbove200 && (i.vix === null || i.vix < T.vixElevated) && (i.hySpread === null || i.hySpread <= T.hyBenign)) { label = 'risk_on'; fired.push('SPY above trend, VIX below 20, HY spread benign'); }
    else { label = 'mixed'; fired.push('no rule matched cleanly (e.g. uptrend with elevated volatility or watchful credit)'); }
    return { label, description: REGIME_LABELS[label], components, rulesFired: fired, coverage: { available, total: fields.length }, missing, version: REGIME_VERSION };
}
