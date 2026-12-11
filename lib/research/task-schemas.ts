// What each research task must return. The schemas are strict: unknown fields, wrong enums or missing fields are
// rejected and the model is asked once to correct them. Evidence ids are validated against the run afterwards.

import { array, enumOf, nullable, number, object, string, type Infer } from '@/lib/ai/schema';
import { ACTIONS, RISK_METHODS, TIMEFRAMES } from '@/lib/research/proposal';

const id = string({ max: 12, pattern: /^E[0-9a-f]{6}$/, description: 'an evidence id from the EVIDENCE section, e.g. E1a2b3c' });
const ids = array(id, { max: 8 });
const text = (max: number, description?: string) => string({ max, description });
const ymd = nullable(string({ max: 10, pattern: /^\d{4}-\d{2}-\d{2}$/, description: 'YYYY-MM-DD, only if the cited evidence gives the date' }));

export const FindingSchema = object({
    statement: text(600),
    type: enumOf(['fact', 'interpretation', 'scenario'] as const, 'fact = stated in the cited evidence; interpretation = your reading of it; scenario = what could happen'),
    evidenceIds: ids,
    stance: enumOf(['supports', 'challenges', 'neutral'] as const),
});

export const AnalysisSchema = object({
    summary: text(1200),
    findings: array(FindingSchema, { max: 12 }),
    risks: array(FindingSchema, { max: 8 }),
    conflicts: array(text(400), { max: 6 }),
    missingInformation: array(text(300), { max: 8 }),
});
export type AnalysisOutput = Infer<typeof AnalysisSchema>;


export const StrategistSchema = object({
    action: enumOf(ACTIONS),
    strategy: text(200),
    timeframe: enumOf(TIMEFRAMES),
    thesis: text(1500),
    bullCase: text(800),
    edge: object({ claim: text(800, 'why the market may be mispricing this; empty if there is no specific edge'), evidenceIds: ids }),
    catalysts: array(object({ event: text(300), date: ymd, evidenceIds: ids }), { max: 6 }),
    entry: object({ low: nullable(number({ min: 0 })), high: nullable(number({ min: 0 })), basis: text(300), evidenceIds: ids }),
    confirmation: array(text(300), { max: 6 }),
    risk: object({ method: enumOf(RISK_METHODS), stop: nullable(number({ min: 0 })), basis: text(400), evidenceIds: ids }),
    targets: array(object({ price: nullable(number({ min: 0 })), scenario: text(300), basis: text(300), evidenceIds: ids }), { max: 4 }),
    invalidation: array(text(300), { max: 6 }),
    reviewInDays: number({ min: 1, max: 365, integer: true }),
    findings: array(FindingSchema, { max: 12 }),
    uncertainty: array(text(300), { max: 6 }),
    missingInformation: array(text(300), { max: 8 }),
});
export type StrategistOutput = Infer<typeof StrategistSchema>;

export const BearSchema = object({
    verdict: enumOf(['thesis_holds', 'thesis_weakened', 'thesis_rejected', 'insufficient_evidence'] as const),
    summary: text(1000),
    challenges: array(object({ statement: text(500), severity: enumOf(['low', 'medium', 'high'] as const), evidenceIds: ids }), { max: 8 }),
    whatWouldChangeMind: array(text(300), { max: 5 }),
    missingInformation: array(text(300), { max: 6 }),
});
export type BearOutput = Infer<typeof BearSchema>;

export const DiscoverySchema = object({
    summary: text(800),
    candidates: array(object({ symbol: string({ max: 20 }), reason: text(500), evidenceIds: ids, priority: enumOf(['high', 'medium', 'low'] as const) }), { max: 10 }),
    rejected: array(object({ symbol: string({ max: 20 }), reason: text(300) }), { max: 15 }),
});
export type DiscoveryOutput = Infer<typeof DiscoverySchema>;

export const BriefingSchema = object({
    executiveSummary: text(1500),
    overnight: array(FindingSchema, { max: 8 }),
    keyRisks: array(FindingSchema, { max: 8 }),
    reasonsToPreserveCash: array(text(300), { max: 6 }),
    deploymentView: text(800),
    limitations: array(text(300), { max: 6 }),
});
export type BriefingOutput = Infer<typeof BriefingSchema>;

export const StopReviewSchema = object({
    recommendation: enumOf(['keep', 'tighten', 'add_stop', 'consider_exit', 'review_manually'] as const),
    suggestedStop: nullable(number({ min: 0 })),
    basis: text(600),
    evidenceIds: ids,
    findings: array(FindingSchema, { max: 8 }),
    missingInformation: array(text(300), { max: 6 }),
});
export type StopReviewOutput = Infer<typeof StopReviewSchema>;

export const ThesisSchema = object({
    status: enumOf(['intact', 'weakening', 'broken', 'insufficient_evidence'] as const),
    summary: text(1200),
    findings: array(FindingSchema, { max: 12 }),
    invalidationTriggered: array(text(300), { max: 6 }),
    missingInformation: array(text(300), { max: 6 }),
});
export type ThesisOutput = Infer<typeof ThesisSchema>;

export const CompareSchema = object({
    summary: text(1200),
    ranking: array(object({ symbol: string({ max: 20 }), rationale: text(500), evidenceIds: ids }), { max: 8 }),
    findings: array(FindingSchema, { max: 12 }),
    missingInformation: array(text(300), { max: 6 }),
});
export type CompareOutput = Infer<typeof CompareSchema>;

export const CustomSchema = object({
    answer: text(3000),
    findings: array(FindingSchema, { max: 12 }),
    conflicts: array(text(400), { max: 6 }),
    missingInformation: array(text(300), { max: 8 }),
});
export type CustomOutput = Infer<typeof CustomSchema>;
