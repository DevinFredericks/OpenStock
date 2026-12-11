// Investment strategy profiles: technical criteria, timeframe, benchmark, constraints and risk rules.
// Pure definitions and validation. Fundamental and qualitative criteria are stored as text for the Phase 4 analyst
// and are always "unverified" here: nothing in Phase 3 treats them as satisfied.

import type { TrendLabel } from '@/lib/analysis/evaluate';
import type { ScreenId, ScreenThresholds } from '@/lib/analysis/screens';
import type { Timeframe } from '@/lib/terminal/types';

export type StrategyProfileData = {
    templateKey: string | null; // which template it started from (null = custom)
    name: string;
    description: string;
    timeframe: Timeframe;
    benchmark: string; // Yahoo symbol of the comparison index or ETF
    technical: {
        allowedTrends: TrendLabel[]; // empty = any
        maxAnnualVolatility: number | null; // 60-day historical volatility ceiling (0.35 = 35%)
        thresholds: Partial<ScreenThresholds>;
        weights: Partial<Record<ScreenId, number>>;
    };
    constraints: { maxPositionPct: number; maxSectorPct: number; maxPortfolioRiskPct: number };
    risk: { riskPerTradePct: number; minRewardRisk: number; requireStop: boolean };
    fundamentalCriteria: string[];
    qualitativeCriteria: string[];
};

export const PROFILE_TEMPLATES: StrategyProfileData[] = [
    {
        templateKey: 'quality_long_term',
        name: 'Long-term quality investing',
        description: 'Durable, high-return businesses bought on weakness and held for years. Technicals only time entries.',
        timeframe: 'long_term',
        benchmark: 'SPY',
        technical: {
            allowedTrends: ['strong_uptrend', 'uptrend', 'sideways'],
            maxAnnualVolatility: 0.45,
            thresholds: { drawdownPct: 0.15, minRewardRisk: 2.5 },
            weights: { approaching_entry: 3, drawdown: 2, ma_recovery: 2, oversold: 1, breakout: 0.5, trend_reversal: 0.5 },
        },
        constraints: { maxPositionPct: 0.1, maxSectorPct: 0.3, maxPortfolioRiskPct: 0.06 },
        risk: { riskPerTradePct: 0.01, minRewardRisk: 2.5, requireStop: false },
        fundamentalCriteria: [
            'Return on invested capital above its cost of capital for at least five years',
            'Free cash flow positive and growing over a full cycle',
            'Net debt below two times EBITDA',
            'Valuation below its own ten-year median on a cash-flow basis',
        ],
        qualitativeCriteria: ['Durable competitive advantage (brand, network, switching costs, scale)', 'Shareholder-aligned management with sound capital allocation'],
    },
    {
        templateKey: 'discounted_growth',
        name: 'Discounted growth',
        description: 'Fast-growing companies after a large drawdown, when growth looks intact but the price has reset.',
        timeframe: 'position',
        benchmark: 'QQQ',
        technical: {
            allowedTrends: [],
            maxAnnualVolatility: 0.7,
            thresholds: { drawdownPct: 0.3, rsiOversold: 35, minRewardRisk: 3 },
            weights: { drawdown: 2.5, oversold: 1.5, trend_reversal: 2, ma_recovery: 2, rs_improvement: 1.5, approaching_entry: 3 },
        },
        constraints: { maxPositionPct: 0.08, maxSectorPct: 0.35, maxPortfolioRiskPct: 0.06 },
        risk: { riskPerTradePct: 0.01, minRewardRisk: 3, requireStop: true },
        fundamentalCriteria: [
            'Revenue growth above 15% a year with stable or rising gross margins',
            'Enterprise value to sales below its own five-year median',
            'Enough cash to reach profitability without heavy dilution',
        ],
        qualitativeCriteria: ['The reason for the drawdown is temporary, not a broken thesis'],
    },
    {
        templateKey: 'trend_following',
        name: 'Trend following',
        description: 'Buy strength: established uptrends, breakouts and improving relative strength, with strict stops.',
        timeframe: 'swing',
        benchmark: 'SPY',
        technical: {
            allowedTrends: ['strong_uptrend', 'uptrend'],
            maxAnnualVolatility: null,
            thresholds: { breakoutRelVolume: 1.5, minRewardRisk: 2 },
            weights: { breakout: 3, rs_improvement: 2.5, ma_recovery: 1.5, approaching_entry: 2, oversold: 0, drawdown: 0, trend_reversal: 0 },
        },
        constraints: { maxPositionPct: 0.1, maxSectorPct: 0.3, maxPortfolioRiskPct: 0.08 },
        risk: { riskPerTradePct: 0.0075, minRewardRisk: 2, requireStop: true },
        fundamentalCriteria: [],
        qualitativeCriteria: ['Exit discipline: the stop is honoured, positions are not averaged down'],
    },
    {
        templateKey: 'commodities_metals',
        name: 'Commodity and precious metals',
        description: 'Commodity producers, royalty companies and metal ETFs, judged against gold and the commodity cycle.',
        timeframe: 'position',
        benchmark: 'GLD',
        technical: {
            allowedTrends: [],
            maxAnnualVolatility: 0.6,
            thresholds: { drawdownPct: 0.25, minRewardRisk: 2.5 },
            weights: { rs_improvement: 2, ma_recovery: 2, drawdown: 1.5, breakout: 1.5, approaching_entry: 3 },
        },
        constraints: { maxPositionPct: 0.12, maxSectorPct: 0.4, maxPortfolioRiskPct: 0.06 },
        risk: { riskPerTradePct: 0.0075, minRewardRisk: 2.5, requireStop: true },
        fundamentalCriteria: [
            'All-in sustaining cost in the lower half of the industry cost curve',
            'Supply/demand deficit or inventory drawdown in the underlying commodity',
            'Balance sheet able to survive a cyclical low',
        ],
        qualitativeCriteria: ['Jurisdiction and permitting risk', 'Real rates and US dollar trend'],
    },
    {
        templateKey: 'speculative_tech_crypto',
        name: 'Speculative technology and crypto',
        description: 'Small, asymmetric bets on early technology and crypto-related assets. Small sizes, wide reward requirements.',
        timeframe: 'swing',
        benchmark: 'QQQ',
        technical: {
            allowedTrends: [],
            maxAnnualVolatility: null,
            thresholds: { minRewardRisk: 4, breakoutRelVolume: 2 },
            weights: { breakout: 2, rs_improvement: 2, trend_reversal: 1.5, approaching_entry: 3, attractive_rr: 3 },
        },
        constraints: { maxPositionPct: 0.04, maxSectorPct: 0.15, maxPortfolioRiskPct: 0.03 },
        risk: { riskPerTradePct: 0.005, minRewardRisk: 4, requireStop: true },
        fundamentalCriteria: ['Runway of at least 18 months', 'Real usage or revenue, not only narrative'],
        qualitativeCriteria: ['Identifiable catalyst', 'Dilution and regulatory risk understood'],
    },
    {
        templateKey: 'capital_preservation',
        name: 'Capital preservation',
        description: 'Low-volatility holdings and defensive income; small risk per position, steady trends only.',
        timeframe: 'long_term',
        benchmark: 'SPY',
        technical: {
            allowedTrends: ['strong_uptrend', 'uptrend', 'sideways'],
            maxAnnualVolatility: 0.25,
            thresholds: { drawdownPct: 0.1, minRewardRisk: 2 },
            weights: { approaching_entry: 3, ma_recovery: 1.5, drawdown: 1, breakout: 0, trend_reversal: 0, oversold: 0.5 },
        },
        constraints: { maxPositionPct: 0.05, maxSectorPct: 0.25, maxPortfolioRiskPct: 0.02 },
        risk: { riskPerTradePct: 0.0025, minRewardRisk: 2, requireStop: true },
        fundamentalCriteria: ['Investment-grade balance sheet', 'Dividend covered by free cash flow'],
        qualitativeCriteria: ['Predictable, non-cyclical demand'],
    },
];

const TRENDS: TrendLabel[] = ['strong_uptrend', 'uptrend', 'sideways', 'downtrend', 'strong_downtrend'];

// Validates user edits; returns the cleaned profile or the first problem found.
export function validateProfile(p: StrategyProfileData): { ok: true; profile: StrategyProfileData } | { ok: false; error: string } {
    const frac = (v: number, name: string, max = 1) => (Number.isFinite(v) && v > 0 && v <= max ? null : `${name} must be between 0 and ${max * 100}%`);
    if (!p.name.trim() || p.name.length > 80) return { ok: false, error: 'Name is required (80 characters at most)' };
    if (!/^[A-Z0-9^.=\-]{1,15}$/.test(p.benchmark.toUpperCase())) return { ok: false, error: 'Benchmark must be a symbol such as SPY' };
    const errs = [
        frac(p.constraints.maxPositionPct, 'Maximum position'),
        frac(p.constraints.maxSectorPct, 'Maximum sector'),
        frac(p.constraints.maxPortfolioRiskPct, 'Maximum portfolio risk', 0.5),
        frac(p.risk.riskPerTradePct, 'Risk per trade', 0.1),
        p.risk.minRewardRisk > 0 && p.risk.minRewardRisk <= 50 ? null : 'Minimum reward-to-risk must be above 0',
        p.technical.maxAnnualVolatility === null || frac(p.technical.maxAnnualVolatility, 'Maximum volatility', 5) === null ? null : 'Maximum volatility must be between 0 and 500%',
        p.technical.allowedTrends.every((t) => TRENDS.includes(t)) ? null : 'Unknown trend label',
    ].filter(Boolean);
    if (errs.length) return { ok: false, error: errs[0]! };
    const lines = (xs: string[]) => xs.map((x) => x.trim()).filter(Boolean).slice(0, 20).map((x) => x.slice(0, 300));
    return {
        ok: true,
        profile: { ...p, name: p.name.trim(), description: p.description.trim().slice(0, 1000), benchmark: p.benchmark.toUpperCase(), fundamentalCriteria: lines(p.fundamentalCriteria), qualitativeCriteria: lines(p.qualitativeCriteria) },
    };
}
