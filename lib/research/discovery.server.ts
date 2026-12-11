// Opportunity discovery: a deterministic screen proposes candidates; a model may only explain and prioritise
// those candidates. Ranking uses strength (relative strength, breakouts, recovering averages, trend), never a
// falling price by itself: "oversold" and "drawdown" hits do not add to the discovery score.
// Candidates are only suggestions: they are added to a watchlist when the user approves them.

import { US_TICKERS } from '@/lib/seo/tickers';
import { analyseItem } from '@/lib/analysis/run.server';
import { makeEvidence, type Evidence, type EvidenceGap } from '@/lib/research/evidence';
import { MONITOR_TEMPLATES } from '@/lib/research/monitor-templates';
import type { ResearchContext } from '@/lib/research/context.server';
import type { ScreenRow } from '@/lib/analysis/run.server';

export const DISCOVERY_SCREENS = ['rs_improvement', 'breakout', 'ma_recovery'] as const;
const MAX_CANDIDATES = 20;

export type Screened = { symbol: string; name: string; sector: string | null; eligible: boolean; reason: string; score: number | null; evidenceId: string | null };

// Pure: whether a screened row qualifies, and its discovery score.
export function discoveryScore(row: Pick<ScreenRow, 'evaluation' | 'screens'>): { eligible: boolean; score: number | null; reason: string } {
    const e = row.evaluation;
    if (!e) return { eligible: false, score: null, reason: 'no price history' };
    const trend = e.trend.label;
    const rs = e.relativeStrength?.r63 ?? null;
    if (trend === 'downtrend' || trend === 'strong_downtrend') return { eligible: false, score: null, reason: `trend is ${trend.replace('_', ' ')}: a lower price alone is not an opportunity` };
    if (trend === 'insufficient_data') return { eligible: false, score: null, reason: 'not enough history' };
    if (trend === 'sideways' && !(rs !== null && rs > 0)) return { eligible: false, score: null, reason: 'sideways without relative strength' };
    const hits = row.screens?.hits.filter((h) => (DISCOVERY_SCREENS as readonly string[]).includes(h.id)) ?? [];
    const score = hits.reduce((a, h) => a + h.strength, 0) + (trend === 'strong_uptrend' ? 1 : trend === 'uptrend' ? 0.5 : 0) + (rs !== null && rs > 0 ? Math.min(1, rs * 5) : 0);
    return { eligible: true, score: +score.toFixed(3), reason: [trend.replace('_', ' '), ...hits.map((h) => h.label), rs !== null ? `3-month relative strength ${(rs * 100).toFixed(1)}%` : null].filter(Boolean).join('; ') };
}

// Pure: which tickers to screen, in a deterministic order.
export function discoveryUniverse(o: { theme: string | null; interests: string; heldSectors: string[]; exclude: Set<string> }): string[] {
    const tpl = o.theme ? MONITOR_TEMPLATES.find((t) => t.templateKey === o.theme || t.name.toLowerCase() === o.theme!.toLowerCase()) : null;
    const words = [...(tpl?.keywords ?? []), ...(o.theme && !tpl ? [o.theme] : []), ...o.interests.split(/[,;\n]/).map((x) => x.trim()).filter((x) => x.length >= 3)].map((w) => w.toLowerCase());
    const matches = (t: (typeof US_TICKERS)[number]) => words.some((w) => t.sector.toLowerCase().includes(w) || t.subIndustry.toLowerCase().includes(w) || t.name.toLowerCase().includes(w));
    let pool = words.length ? US_TICKERS.filter(matches) : o.heldSectors.length ? US_TICKERS.filter((t) => o.heldSectors.includes(t.sector)) : US_TICKERS.filter((t) => t.indexes.length === 2);
    if (!pool.length) pool = US_TICKERS.filter((t) => t.indexes.length === 2);
    const ordered = [...pool].sort((a, b) => b.indexes.length - a.indexes.length || a.symbol.localeCompare(b.symbol)).map((t) => t.symbol);
    const extra = (tpl?.symbols ?? []).filter((s) => /^[A-Z.]{1,6}$/.test(s));
    return [...new Set([...extra, ...ordered])].filter((s) => !o.exclude.has(s)).slice(0, MAX_CANDIDATES);
}

export async function discoveryCandidates(ctx: ResearchContext, o: { theme: string | null; force?: boolean }): Promise<{ items: Evidence[]; gaps: EvidenceGap[]; screened: Screened[] }> {
    const exclude = new Set([...ctx.investment.positions.map((p) => p.symbol), ...ctx.investment.watchlist, ...ctx.investment.plans.map((p) => p.symbol), ...ctx.investment.watchlists.flatMap((l) => l.symbols)]);
    const heldSectors = [...new Set(ctx.investment.positions.map((p) => p.sector).filter((s): s is string => !!s))];
    const symbols = discoveryUniverse({ theme: o.theme, interests: ctx.settings.preferences.interests, heldSectors, exclude });
    const items: Evidence[] = [];
    const gaps: EvidenceGap[] = [];
    const screened: Screened[] = [];
    for (const sym of symbols) {
        const t = US_TICKERS.find((x) => x.symbol === sym);
        const row = await analyseItem({
            key: `discover:${sym}`, symbol: sym, name: t?.name ?? sym, instrument: null, sources: ['discovery'], holding: null, plan: null, watchlists: [],
            subject: { assetType: 'stock', symbol: sym, exchange: null, currency: null, dataSymbol: sym, ibkrConid: null },
        }, { settings: ctx.analysisSettings, profile: null, benchmarks: ctx.benchmarks, now: ctx.now, force: o.force }).catch(() => null);
        if (!row) { gaps.push({ source: 'Price history', topic: sym, reason: 'evaluation failed' }); continue; }
        const d = discoveryScore(row);
        let evidenceId: string | null = null;
        if (d.eligible && row.evaluation) {
            const e = row.evaluation;
            const ev = makeEvidence({
                key: `discover:${sym}:${e.source.lastBarDate}`, kind: 'technical', title: `Screened candidate ${sym} (${t?.name ?? sym}; ${t?.sector ?? 'sector unknown'})`, publisher: 'Market Wizards Terminal (computed)',
                url: null, publishedAt: null, eventDate: e.source.lastBarDate, retrievedAt: e.source.fetchedAt ?? ctx.now.toISOString(), cache: row.history.status === 'stale' ? 'stale' : 'fresh', structured: true, excerpt: null,
                data: { symbol: sym, name: t?.name ?? null, sector: t?.sector ?? null, subIndustry: t?.subIndustry ?? null, discoveryScore: d.score, why: d.reason, price: e.price.value, trend: e.trend.label, rsi14: e.rsi14, fromHigh52w: e.range52w.fromHigh, relativeStrength63: e.relativeStrength?.r63 ?? null, screens: row.screens?.hits.map((h) => h.id) ?? [] },
            });
            items.push(ev);
            evidenceId = ev.id;
        }
        screened.push({ symbol: sym, name: t?.name ?? sym, sector: t?.sector ?? null, eligible: d.eligible, reason: d.reason, score: d.score, evidenceId });
    }
    screened.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
    return { items: items.sort((a, b) => ((b.data as { discoveryScore: number }).discoveryScore - (a.data as { discoveryScore: number }).discoveryScore)).slice(0, 12), gaps, screened };
}
