import { describe, expect, it } from 'vitest';
import { extractNumbers, isAnchored, levelAnchors, numberSupported, verifyFindings } from '@/lib/research/verify';
import { validateProposal, type ValidationInput } from '@/lib/research/validate';
import { makeEvidence, type Evidence } from '@/lib/research/evidence';
import type { StrategistOutput } from '@/lib/research/task-schemas';

const now = new Date('2026-12-11T15:00:00Z');
const ev = (o: Partial<Evidence> & { key: string; kind: Evidence['kind'] }): Evidence => makeEvidence({ title: 't', publisher: 'p', url: null, publishedAt: null, eventDate: '2026-12-10', retrievedAt: now.toISOString(), cache: 'fresh', structured: true, data: null, excerpt: null, ...o });
const fund = ev({ key: 'f', kind: 'fundamentals', data: { revenue: 478_834_000_000, netMargin: 0.276, eps: 8.98 } });
const tech = ev({ key: 't', kind: 'technical', data: { price: 100, sma50: 95, sma200: 90, supports: [94.8, 88], resistances: [112, 125], atr14: 2.5 } });
const news = ev({ key: 'n', kind: 'news', structured: false, excerpt: 'Acme raised guidance to $12 billion.' });
const known = new Map([fund, tech, news].map((e) => [e.id, e]));

describe('citations and figures', () => {
    it('extracts asserted numbers but not dates, years, quarters or small counts', () => {
        expect(extractNumbers('Revenue was $478.8 billion in FY2026, up 6.4% over 3 years (2026-09-26), Q3 2026').map((n) => n.raw)).toEqual(['$478.8 billion', '6.4%']);
    });
    it('matches numbers with rounding and scaling', () => {
        expect(numberSupported([478.8e9, 478.8], [478_834_000_000])).toBe(true);
        expect(numberSupported([0.276, 27.6], [0.276])).toBe(true);
        expect(numberSupported([0.31, 31], [0.276])).toBe(false);
    });
    it('removes hallucinated citations, uncited facts and facts with invented figures; keeps cited interpretations', () => {
        const flags: string[] = [];
        const out = verifyFindings([
            { statement: 'Revenue was $478.8 billion', type: 'fact', evidenceIds: [fund.id, 'Edeadbe'], stance: 'supports' },
            { statement: 'Net margin was 31%', type: 'fact', evidenceIds: [fund.id], stance: 'supports' },
            { statement: 'Management is excellent', type: 'fact', evidenceIds: [], stance: 'supports' },
            { statement: 'Guidance of $12 billion was raised', type: 'fact', evidenceIds: [news.id], stance: 'supports' },
            { statement: 'Margins look durable', type: 'interpretation', evidenceIds: ['Edeadbe'], stance: 'supports' },
        ], known, 'fundamental analysis', flags);
        expect(out.map((f) => f.statement)).toEqual(['Revenue was $478.8 billion', 'Guidance of $12 billion was raised', 'Margins look durable']);
        expect(out[0].evidenceIds).toEqual([fund.id]);
        expect(out[2].flags).toEqual(['uncited']);
        expect(flags.join('\n')).toMatch(/Removed citation Edeadbe/);
        expect(flags.join('\n')).toMatch(/figures not found in its sources \(31%\)/);
        expect(flags.join('\n')).toMatch(/uncited fact/);
    });
    it('anchors levels to evidence, technical levels or ATR multiples only', () => {
        const a = levelAnchors({ price: 100, atr: 2.5, technical: tech.data, cited: [] });
        expect(isAnchored(95, a)).toBe(true); // SMA50
        expect(isAnchored(95.1, a)).toBe(true); // ATR multiple/support within tolerance
        expect(isAnchored(140, a)).toBe(false);
        expect(isAnchored(null, a)).toBeNull();
    });
});

const draft = (o: Partial<StrategistOutput> = {}): StrategistOutput => ({
    action: 'initiate', strategy: 'Trend pullback', timeframe: 'position', thesis: 'Uptrend with support at the 50-day average.', bullCase: 'Breakout to new highs.',
    edge: { claim: 'Estimate revisions lag the guidance raise.', evidenceIds: [news.id] },
    catalysts: [{ event: 'Q4 earnings', date: '2027-01-29', evidenceIds: [] }],
    entry: { low: 95, high: 100, basis: '50-day average to price', evidenceIds: [tech.id] },
    confirmation: [],
    risk: { method: 'stop_loss', stop: 88, basis: 'below the 88 support', evidenceIds: [tech.id] },
    targets: [{ price: 125, scenario: 'base', basis: 'prior resistance', evidenceIds: [tech.id] }],
    invalidation: ['Close below 88'], reviewInDays: 20, findings: [], uncertainty: [], missingInformation: [], ...o,
});
const input = (o: Partial<ValidationInput> = {}): ValidationInput => ({
    now, draft: draft(), findings: [], bear: { verdict: 'thesis_holds', summary: 'ok', challenges: [], whatWouldChangeMind: [], missingInformation: [] }, flags: [], demoAnalysis: false,
    instrument: { symbol: 'ACME', name: 'Acme', exchange: 'NASDAQ', currency: 'USD', assetType: 'stock', sector: 'Tech', instrumentId: 'i1' },
    price: { value: 100, date: '2026-12-10', source: 'yahoo', status: 'fresh', ageDays: 1, demo: false }, maxPriceAgeDays: 4, atr: 2.5,
    anchors: levelAnchors({ price: 100, atr: 2.5, technical: tech.data, cited: [] }),
    holding: null, fxToBase: 1, baseCurrency: 'USD', portfolioValueBase: 100_000, uncommittedCashBase: 50_000,
    mandate: { name: 'Growth sleeve', environment: 'paper', baseCurrency: 'USD', riskBudgetBase: 500, riskBudgetReason: null, maxPositionBase: 20_000, availableCapitalBase: 30_000, existingExposureBase: 0, minRewardRisk: 2, aggregateRiskBase: 1000, maxAggregateRiskBase: 5000, riskUnknown: [], violations: [] },
    mandateNote: null,
    profile: { name: 'Trend', riskPerTradePct: 0.005, minRewardRisk: 2, requireStop: false, maxPositionPct: 0.2, assumedDrawdown: 0.25 },
    openRecommendations: [], trackRecord: null, costs: { feePerUnit: 0, feePct: 0, minFee: 0, slippagePct: 0 },
    analyses: { fundamental: null, technical: null, catalysts: null, macro: null }, ...o,
});

describe('deterministic validation', () => {
    it('a complete, compliant proposal is actionable, sized by Phase 3 maths, and labels the edge a hypothesis', () => {
        const p = validateProposal(input());
        expect(p.status).toBe('actionable');
        expect(p.rewardRisk.gross).toBeCloseTo((125 - 100) / (100 - 88), 10);
        expect(p.sizing).toMatchObject({ quantity: 41, binding: 'risk' }); // floor(500 / 12)
        expect(p.edge.status).toBe('hypothesis');
        expect(p.risk.note).toMatch(/not a guarantee/);
        expect(p.risk.note).not.toMatch(/maximum loss is/i);
    });
    it('the model cannot override limits: insufficient reward to risk downgrades to no action', () => {
        const p = validateProposal(input({ draft: draft({ targets: [{ price: 110, scenario: 'base', basis: '', evidenceIds: [] }] }) }));
        expect(p).toMatchObject({ proposedAction: 'initiate', action: 'no_action', status: 'downgraded' });
        expect(p.statusReasons.join(' ')).toMatch(/Reward to risk: 0\.83 : 1/);
    });
    it('each principle is required: no risk method, no edge, no target', () => {
        expect(validateProposal(input({ draft: draft({ risk: { method: 'none', stop: null, basis: '', evidenceIds: [] } }) })).principles.riskManagement.status).toBe('fail');
        expect(validateProposal(input({ draft: draft({ edge: { claim: 'cheap now', evidenceIds: [] } }) }))).toMatchObject({ action: 'no_action', edge: { status: 'missing' } });
        expect(validateProposal(input({ draft: draft({ targets: [] }) })).principles.asymmetry.detail).toMatch(/No priced target/);
    });
    it('supports non-stop risk methods with their own sizing', () => {
        const size = validateProposal(input({ draft: draft({ risk: { method: 'position_size_only', stop: null, basis: 'small starter', evidenceIds: [] }, targets: [{ price: 260, scenario: 'base', basis: '', evidenceIds: [] }] }) }));
        expect(size.sizing?.quantity).toBe(5); // 500 / 100 per unit at risk
        expect(size.risk.note).toMatch(/whole position/);
        const thesis = validateProposal(input({ draft: draft({ risk: { method: 'thesis_review', stop: null, basis: '', evidenceIds: [] }, targets: [{ price: 160, scenario: 'base', basis: '', evidenceIds: [] }] }) }));
        expect(thesis.risk.assumedDrawdown).toBe(0.25);
        expect(thesis.sizing?.quantity).toBe(20); // 500 / 25
        expect(validateProposal(input({ profile: { ...input().profile, requireStop: true }, draft: draft({ risk: { method: 'thesis_review', stop: null, basis: '', evidenceIds: [] } }) })).principles.riskManagement.detail).toMatch(/requires a stop/);
    });
    it('stale or missing prices and unknown listings downgrade to insufficient evidence', () => {
        expect(validateProposal(input({ price: { ...input().price, ageDays: 9, date: '2026-12-02' } }))).toMatchObject({ action: 'insufficient_evidence', status: 'downgraded' });
        expect(validateProposal(input({ price: { ...input().price, value: null } })).action).toBe('insufficient_evidence');
        expect(validateProposal(input({ instrument: { ...input().instrument, currency: null } })).action).toBe('insufficient_evidence');
    });
    it('unsupported instrument types are rejected for buying', () => {
        expect(validateProposal(input({ instrument: { ...input().instrument, assetType: 'option' } }))).toMatchObject({ status: 'rejected', action: 'no_action' });
    });
    it('position, capital and aggregate-risk limits bind; missing FX refuses sizing', () => {
        const m = input().mandate!;
        expect(validateProposal(input({ mandate: { ...m, availableCapitalBase: 0 } }))).toMatchObject({ action: 'wait_for_entry', status: 'downgraded' });
        expect(validateProposal(input({ mandate: { ...m, maxPositionBase: 2000 } })).sizing).toMatchObject({ quantity: 20, binding: 'allocation' });
        expect(validateProposal(input({ mandate: { ...m, aggregateRiskBase: 4800 } })).checks.find((c) => c.id === 'aggregate_risk')?.status).toBe('fail');
        const fx = validateProposal(input({ instrument: { ...input().instrument, currency: 'EUR' }, fxToBase: null }));
        expect(fx.checks.find((c) => c.id === 'sizing')?.detail).toMatch(/No FX rate/);
    });
    it('price above the entry range becomes wait-for-entry; unanchored levels and demo data are conditional', () => {
        expect(validateProposal(input({ price: { ...input().price, value: 108 } }))).toMatchObject({ action: 'wait_for_entry', status: 'conditional' });
        const odd = validateProposal(input({ draft: draft({ targets: [{ price: 141.37, scenario: 'base', basis: '', evidenceIds: [] }] }) }));
        expect(odd.status).toBe('conditional');
        expect(odd.statusReasons.join(' ')).toMatch(/target 1: not anchored/);
        expect(validateProposal(input({ demoAnalysis: true })).statusReasons[0]).toMatch(/DEMO analysis/);
    });
    it('duplicates are rejected; changed levels supersede', () => {
        const open = [{ id: 'rec000001', action: 'initiate' as const, entryLow: 95, entryHigh: 100, stop: 88, createdAt: '2026-12-10T00:00:00Z', reviewDate: '2026-12-30T00:00:00Z' }];
        expect(validateProposal(input({ openRecommendations: open }))).toMatchObject({ status: 'rejected' });
        expect(validateProposal(input({ openRecommendations: [{ ...open[0], stop: 85 }] })).status).toBe('actionable');
    });
    it('a rejected thesis in the independent bear review stops the buy', () => {
        const p = validateProposal(input({ bear: { verdict: 'thesis_rejected', summary: 'Guidance is one-off', challenges: [{ statement: 'x', severity: 'high', evidenceIds: [] }], whatWouldChangeMind: [], missingInformation: [] } }));
        expect(p).toMatchObject({ action: 'no_action', status: 'downgraded' });
    });
    it('an edge is demonstrated only by a sufficient positive track record', () => {
        expect(validateProposal(input({ trackRecord: { strategy: 'Trend pullback', resolved: 12, expectancyR: 0.8 } })).edge.basis).toMatch(/12 resolved .* 30 needed/);
        expect(validateProposal(input({ trackRecord: { strategy: 'Trend pullback', resolved: 40, expectancyR: 0.3 } })).edge.status).toBe('demonstrated');
    });
    it('risk-reducing actions do not need new-capital checks', () => {
        const p = validateProposal(input({ draft: draft({ action: 'reduce', edge: { claim: '', evidenceIds: [] }, targets: [] }), holding: { quantity: 50, avgCost: 80, valueBase: 5000, weight: 0.05 } }));
        expect(p).toMatchObject({ action: 'reduce', status: 'actionable', sizing: null });
    });
});
