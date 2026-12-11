// Demo research outputs: deterministic, built only from the evidence, and labelled DEMO in every summary. They
// exercise the full workflow (schemas, verification, validation, storage, UI) without an AI provider. They are not
// analysis and are never shown as such.

import type { Evidence } from '@/lib/research/evidence';
import type { AnalysisOutput, BearOutput, BriefingOutput, CompareOutput, CustomOutput, DiscoveryOutput, StopReviewOutput, StrategistOutput, ThesisOutput } from '@/lib/research/task-schemas';

const TAG = 'DEMO (no AI model):';
type Tech = { price?: number | null; atr14?: number | null; trend?: string | null; sma50?: number | null; sma200?: number | null; rsi14?: number | null; supports?: number[]; resistances?: number[]; plan?: { entryLow: number | null; entryHigh: number | null; stop: number | null; target: number | null } | null; held?: boolean };

const r2 = (x: number) => Math.round(x * 100) / 100;
const techOf = (items: Evidence[]) => items.find((e) => e.kind === 'technical');

export function demoAnalysis(kind: string, items: Evidence[]): AnalysisOutput {
    const findings: AnalysisOutput['findings'] = [];
    for (const e of items.slice(0, 6)) {
        findings.push({ statement: `${e.title} (${e.publisher}${e.eventDate ? `, as of ${e.eventDate}` : ''})`, type: 'interpretation', evidenceIds: [e.id], stance: 'neutral' });
    }
    return { summary: `${TAG} ${kind} summary listing ${items.length} evidence item(s) without interpreting them.`, findings, risks: [], conflicts: [], missingInformation: items.length ? [] : ['No evidence available'] };
}

export function demoStrategist(sym: string, items: Evidence[]): StrategistOutput {
    const t = techOf(items);
    const d = (t?.data ?? {}) as Tech;
    const ids = t ? [t.id] : [];
    const base: StrategistOutput = {
        action: 'insufficient_evidence', strategy: 'Demo rule: trend and ATR levels', timeframe: 'position', thesis: `${TAG} no technical evidence for ${sym}.`, bullCase: `${TAG} none`,
        edge: { claim: '', evidenceIds: [] }, catalysts: [], entry: { low: null, high: null, basis: 'none', evidenceIds: [] }, confirmation: [],
        risk: { method: 'none', stop: null, basis: 'none', evidenceIds: [] }, targets: [], invalidation: [], reviewInDays: 10, findings: [], uncertainty: ['Demo output'], missingInformation: ['A real AI analysis'],
    };
    if (!t || !d.price || !d.atr14) return base;
    const p = d.price, atr = d.atr14;
    const up = d.trend === 'uptrend' || d.trend === 'strong_uptrend';
    const down = d.trend === 'downtrend' || d.trend === 'strong_downtrend';
    const common = { findings: [{ statement: `Trend classified by the terminal as ${d.trend ?? 'unknown'}`, type: 'fact' as const, evidenceIds: ids, stance: up ? 'supports' as const : 'challenges' as const }] };
    if (d.held) return { ...base, ...common, action: down ? 'review_stop' : 'hold', thesis: `${TAG} held; trend ${d.trend}.`, bullCase: `${TAG} trend ${d.trend}`, invalidation: ['Trend turns down'] };
    if (down) return { ...base, ...common, action: 'avoid', thesis: `${TAG} the terminal classifies the trend as ${d.trend}; a lower price alone is not a reason to buy.` };
    if (!up) return { ...base, ...common, action: 'no_action', thesis: `${TAG} no clear trend.` };
    return {
        ...base, ...common,
        action: 'initiate', thesis: `${TAG} uptrend; entry near the price with an ATR-based stop and target.`, bullCase: `${TAG} the uptrend continues.`,
        edge: { claim: `${TAG} placeholder edge citing the computed trend (not a real edge).`, evidenceIds: ids },
        entry: { low: r2(p - 0.5 * atr), high: r2(p), basis: 'price and half an ATR below', evidenceIds: ids },
        risk: { method: 'stop_loss', stop: r2(p - 2 * atr), basis: 'two ATRs below the price', evidenceIds: ids },
        targets: [{ price: r2(p + 4 * atr), scenario: 'base', basis: 'four ATRs above the price', evidenceIds: ids }],
        invalidation: ['Close below the stop', 'Trend classification turns down'], reviewInDays: 10,
    };
}

export function demoBear(items: Evidence[]): BearOutput {
    const d = (techOf(items)?.data ?? {}) as Tech;
    const hot = (d.rsi14 ?? 50) > 70;
    return { verdict: hot ? 'thesis_weakened' : 'thesis_holds', summary: `${TAG} rule-based review${hot ? ': RSI above 70, extended' : ''}.`, challenges: hot ? [{ statement: 'Momentum is extended', severity: 'medium', evidenceIds: techOf(items) ? [techOf(items)!.id] : [] }] : [], whatWouldChangeMind: [], missingInformation: ['A real AI review'] };
}

export function demoDiscovery(candidates: { symbol: string; evidenceId: string; score: number | null }[]): DiscoveryOutput {
    const ranked = [...candidates].filter((c) => c.score !== null).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    return {
        summary: `${TAG} the top screened candidates by the terminal's score.`,
        candidates: ranked.slice(0, 5).map((c, i) => ({ symbol: c.symbol, reason: `${TAG} screen score ${c.score}`, evidenceIds: [c.evidenceId], priority: i === 0 ? 'high' : 'medium' })),
        rejected: candidates.filter((c) => c.score === null).slice(0, 10).map((c) => ({ symbol: c.symbol, reason: 'Not ranked by the screens' })),
    };
}

export function demoBriefing(kind: string, items: Evidence[]): BriefingOutput {
    const regime = items.find((e) => e.title.startsWith('Market regime'));
    return {
        executiveSummary: `${TAG} ${kind} briefing assembled from the terminal's computed data. ${regime ? regime.title : 'Regime unavailable.'}`,
        overnight: [], keyRisks: regime ? [{ statement: regime.title, type: 'fact', evidenceIds: [regime.id], stance: 'neutral' }] : [],
        reasonsToPreserveCash: ['Demo output: no AI judgement was applied'], deploymentView: `${TAG} see the validated proposals; nothing here is a recommendation.`, limitations: ['Demo provider: summaries are placeholders'],
    };
}

export const demoStopReview = (items: Evidence[]): StopReviewOutput => ({ recommendation: 'review_manually', suggestedStop: null, basis: `${TAG} no judgement applied.`, evidenceIds: techOf(items) ? [techOf(items)!.id] : [], findings: [], missingInformation: ['A real AI review'] });
export const demoThesis = (): ThesisOutput => ({ status: 'insufficient_evidence', summary: `${TAG} the thesis was not assessed.`, findings: [], invalidationTriggered: [], missingInformation: ['A real AI review'] });
export const demoCompare = (syms: string[]): CompareOutput => ({ summary: `${TAG} listed in the order given; not compared.`, ranking: syms.map((s) => ({ symbol: s, rationale: `${TAG} not assessed`, evidenceIds: [] })), findings: [], missingInformation: ['A real AI comparison'] });
export const demoCustom = (q: string, items: Evidence[]): CustomOutput => ({ answer: `${TAG} the question "${q.slice(0, 200)}" was not answered. ${items.length} evidence item(s) were gathered and are listed below.`, findings: [], conflicts: [], missingInformation: ['A real AI answer'] });
