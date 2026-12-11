// Deterministic validation of a drafted proposal. Pure. The model's draft is an input like any other: it cannot
// change prices, sizes, limits or the outcome of a check. The three principles (risk management, asymmetric reward
// to risk, a demonstrable edge) must all be addressed before a buying proposal is actionable; anything missing
// downgrades it.

import { sizePosition, SIZEABLE_TYPES, type SizingResult } from '@/lib/deploy/sizing';
import { isAnchored } from '@/lib/research/verify';
import {
    BUYING_ACTIONS, PROPOSAL_SCHEMA_VERSION,
    type Action, type Check, type Finding, type Proposal, type ProposalStatus, type RiskMethod, type Timeframe,
} from '@/lib/research/proposal';
import type { BearOutput, StrategistOutput } from '@/lib/research/task-schemas';

export type MandateContext = {
    name: string;
    environment: string; // paper | live | manual | none
    baseCurrency: string;
    riskBudgetBase: number | null;
    riskBudgetReason: string | null;
    maxPositionBase: number | null;
    availableCapitalBase: number; // fundable now, net of pending buys and the cash reserve
    existingExposureBase: number;
    minRewardRisk: number | null;
    aggregateRiskBase: number; // estimated risk of existing holdings
    maxAggregateRiskBase: number | null;
    riskUnknown: string[];
    violations: string[];
};

export type ValidationInput = {
    now: Date;
    draft: StrategistOutput; // already citation-checked
    findings: Finding[]; // verified
    bear: BearOutput | null;
    flags: string[];
    demoAnalysis: boolean;
    instrument: Proposal['instrument'];
    price: Proposal['price'];
    maxPriceAgeDays: number;
    atr: number | null;
    anchors: number[];
    holding: { quantity: number; avgCost: number; valueBase: number | null; weight: number | null } | null;
    fxToBase: number | null;
    baseCurrency: string;
    portfolioValueBase: number | null;
    uncommittedCashBase: number | null;
    mandate: MandateContext | null;
    mandateNote: string | null; // why no mandate applies
    profile: { name: string | null; riskPerTradePct: number; minRewardRisk: number; requireStop: boolean; maxPositionPct: number | null; assumedDrawdown: number };
    openRecommendations: { id: string; action: Action; entryLow: number | null; entryHigh: number | null; stop: number | null; createdAt: string; reviewDate: string }[];
    trackRecord: { strategy: string; resolved: number; expectancyR: number | null } | null;
    costs: { feePerUnit: number; feePct: number; minFee: number; slippagePct: number };
    analyses: Proposal['analyses'];
};

const DAY = 86_400_000;
const EXPIRY_DAYS: Record<Timeframe, number> = { swing: 5, position: 10, long_term: 30 };
const MIN_DEMONSTRATED = 30;
const STOP_NOTE = 'Estimated loss if the position is exited at the stop, including assumed slippage and fees. A stop is not a guarantee: gaps and fast markets can fill it lower, so the actual loss can be larger.';

const near = (a: number | null, b: number | null, tol = 0.01) => (a === null && b === null) || (a !== null && b !== null && Math.abs(a - b) <= tol * Math.max(Math.abs(b), 1e-9));
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function validateProposal(i: ValidationInput): Proposal {
    const d = i.draft;
    const checks: Check[] = [];
    const reasons: string[] = [];
    const add = (id: string, label: string, status: Check['status'], detail: string) => { const c = { id, label, status, detail }; checks.push(c); return c; };
    const buying = BUYING_ACTIONS.includes(d.action);
    const price = i.price.value;

    // ---- Data integrity ----
    const identity = add('identity', 'Instrument identity', i.instrument.symbol && i.instrument.currency ? 'pass' : 'fail', i.instrument.currency ? `${i.instrument.symbol} · ${i.instrument.exchange ?? 'exchange unknown'} · ${i.instrument.currency}` : 'Currency unknown: the listing could not be confirmed');
    const fresh = price === null
        ? add('price', 'Verified price', 'fail', 'No verified price')
        : i.price.ageDays !== null && i.price.ageDays > i.maxPriceAgeDays
            ? add('price', 'Verified price', 'fail', `Price from ${i.price.date} is ${i.price.ageDays.toFixed(1)} days old (limit ${i.maxPriceAgeDays})`)
            : add('price', 'Verified price', i.price.demo ? 'warn' : 'pass', `${price} ${i.instrument.currency ?? ''} on ${i.price.date} from ${i.price.source}${i.price.demo ? ' (DEMO data)' : ''}`);
    const typeOk = !buying || (SIZEABLE_TYPES as readonly string[]).includes(i.instrument.assetType);
    add('type', 'Supported instrument type', typeOk ? (buying ? 'pass' : 'na') : 'fail', typeOk ? i.instrument.assetType : `${i.instrument.assetType} cannot be sized by the terminal (supported: ${SIZEABLE_TYPES.join(', ')})`);

    // ---- Levels ----
    let entryLow = d.entry.low, entryHigh = d.entry.high;
    if (entryLow !== null && entryHigh !== null && entryLow > entryHigh) [entryLow, entryHigh] = [entryHigh, entryLow];
    const entryRef = entryHigh ?? entryLow ?? price; // worst-case fill for a long: the top of the range
    const entryAnchored = entryLow === null && entryHigh === null ? null : (isAnchored(entryLow, i.anchors) ?? true) && (isAnchored(entryHigh, i.anchors) ?? true);
    let priceOutsideEntry: string | null = null;
    if (buying && price !== null && entryHigh !== null && price > entryHigh * 1.01) priceOutsideEntry = `price ${price} is above the entry range (${entryLow ?? '–'}–${entryHigh})`;
    if (buying && entryRef !== null && price !== null && Math.abs(entryRef / price - 1) > 0.25) add('entry_distance', 'Entry near the market', 'warn', `Entry ${entryRef} is ${pct(Math.abs(entryRef / price - 1))} from the price: a distant, conditional level`);

    // ---- Principle 1: risk management ----
    const method: RiskMethod = d.risk.method;
    let perUnitStop: number | null = null; // the price at which the risk estimate is computed
    let assumedDrawdown: number | null = null;
    let riskDetail = '';
    let riskStatus: Check['status'] = 'pass';
    const stopAnchored = method === 'stop_loss' ? isAnchored(d.risk.stop, i.anchors) : null;
    if (!buying) { riskStatus = 'na'; riskDetail = 'No new capital'; }
    else if (method === 'none') { riskStatus = 'fail'; riskDetail = 'No way to limit or size the downside was given'; }
    else if (i.profile.requireStop && method !== 'stop_loss') { riskStatus = 'fail'; riskDetail = `The strategy profile${i.profile.name ? ` "${i.profile.name}"` : ''} requires a stop`; }
    else if (method === 'stop_loss') {
        if (d.risk.stop === null || entryRef === null || d.risk.stop >= entryRef) { riskStatus = 'fail'; riskDetail = d.risk.stop === null ? 'Stop-loss method without a stop level' : `Stop ${d.risk.stop} is not below the entry ${entryRef}`; }
        else {
            perUnitStop = d.risk.stop;
            const dist = (entryRef - d.risk.stop) / entryRef;
            riskDetail = `Stop ${d.risk.stop} (${pct(dist)} below entry ${entryRef})`;
            if (i.atr && entryRef - d.risk.stop < 0.5 * i.atr) { riskStatus = 'warn'; riskDetail += `; tighter than half an ATR (${i.atr.toFixed(2)}): likely to be hit by normal noise`; }
            if (stopAnchored === false) { riskStatus = 'warn'; riskDetail += '; not anchored to a level in the evidence'; }
        }
    } else if (method === 'position_size_only') {
        perUnitStop = 0;
        riskDetail = 'Sized so that losing the whole position stays within the risk budget';
    } else {
        assumedDrawdown = i.profile.assumedDrawdown;
        perUnitStop = entryRef !== null ? entryRef * (1 - assumedDrawdown) : null;
        riskDetail = `Thesis review with an assumed ${pct(assumedDrawdown)} drawdown for sizing (no stop order)`;
    }
    const riskCheck = add('risk_management', 'Principle: risk management', riskStatus, riskDetail);

    // ---- Principle 2: asymmetric reward to risk ----
    const minRR = i.mandate?.minRewardRisk ?? i.profile.minRewardRisk;
    const priced = d.targets.filter((t) => t.price !== null);
    const baseTarget = priced.length ? priced[0].price! : null;
    let gross: number | null = null;
    let asym: Check;
    if (!buying) asym = add('asymmetry', 'Principle: asymmetric reward to risk', 'na', 'No new capital');
    else if (baseTarget === null || entryRef === null || perUnitStop === null) asym = add('asymmetry', 'Principle: asymmetric reward to risk', 'fail', baseTarget === null ? 'No priced target: reward to risk cannot be computed' : 'No risk level: reward to risk cannot be computed');
    else if (baseTarget <= entryRef) asym = add('asymmetry', 'Principle: asymmetric reward to risk', 'fail', `Target ${baseTarget} is not above the entry ${entryRef}`);
    else {
        gross = (baseTarget - entryRef) / (entryRef - perUnitStop);
        asym = add('asymmetry', 'Principle: asymmetric reward to risk', gross >= minRR ? 'pass' : 'fail', `${gross.toFixed(2)} : 1 from entry ${entryRef} to target ${baseTarget}${method === 'position_size_only' ? ' (risk = the whole entry price)' : ''}; minimum ${minRR}`);
    }
    const targetsAnchored = d.targets.map((t) => isAnchored(t.price, i.anchors));

    // ---- Principle 3: a demonstrable edge ----
    const edgeIds = d.edge.evidenceIds;
    const demonstrated = !!i.trackRecord && i.trackRecord.resolved >= MIN_DEMONSTRATED && (i.trackRecord.expectancyR ?? 0) > 0;
    const edgeStatus: Proposal['edge']['status'] = !d.edge.claim.trim() || !edgeIds.length ? 'missing' : demonstrated ? 'demonstrated' : 'hypothesis';
    const edgeBasis = edgeStatus === 'missing'
        ? (!d.edge.claim.trim() ? 'No specific edge was stated' : 'The edge cites no evidence from this run')
        : demonstrated
            ? `Track record for "${i.trackRecord!.strategy}": ${i.trackRecord!.resolved} resolved recommendations, expectancy ${i.trackRecord!.expectancyR!.toFixed(2)}R (hypothetical, before taxes)`
            : `Hypothesis: cited, but not yet demonstrated${i.trackRecord ? ` (${i.trackRecord.resolved} resolved recommendations for this strategy; ${MIN_DEMONSTRATED} needed)` : ' (no track record yet)'}`;
    const edgeCheck = add('edge', 'Principle: demonstrable edge', !buying ? 'na' : edgeStatus === 'missing' ? 'fail' : edgeStatus === 'demonstrated' ? 'pass' : 'warn', edgeBasis);

    // ---- FX, sizing, limits ----
    let sizing: Proposal['sizing'] = null;
    let sizingFail: string | null = null;
    let rrNet: number | null = null;
    if (buying && typeOk && entryRef !== null && perUnitStop !== null && riskStatus !== 'fail') {
        const fx = i.instrument.currency === (i.mandate?.baseCurrency ?? i.baseCurrency) ? 1 : i.fxToBase;
        const riskBudget = i.mandate ? i.mandate.riskBudgetBase : i.portfolioValueBase !== null ? i.portfolioValueBase * i.profile.riskPerTradePct : null;
        if (fx === null) sizingFail = `No FX rate from ${i.instrument.currency} to ${i.mandate?.baseCurrency ?? i.baseCurrency}: size not computed`;
        else if (riskBudget === null || riskBudget <= 0) sizingFail = i.mandate?.riskBudgetReason ?? 'No risk budget (no mandate and no portfolio value)';
        else {
            const r: SizingResult = sizePosition({
                assetType: i.instrument.assetType, direction: 'long', entry: entryRef, stop: perUnitStop > 0 ? perUnitStop : entryRef * 1e-6, /* size-only: the whole price is at risk */ target: baseTarget, multiplier: 1,
                increment: i.instrument.assetType === 'crypto' ? 0.0001 : 1, fxToBase: fx, riskBudgetBase: riskBudget,
                maxPositionBase: i.mandate?.maxPositionBase ?? (i.profile.maxPositionPct !== null && i.portfolioValueBase !== null ? i.profile.maxPositionPct * i.portfolioValueBase : null),
                existingExposureBase: i.mandate?.existingExposureBase ?? i.holding?.valueBase ?? 0,
                availableCapitalBase: i.mandate ? i.mandate.availableCapitalBase : i.uncommittedCashBase,
                feePerUnit: i.costs.feePerUnit, feePct: i.costs.feePct, minFee: i.costs.minFee, slippagePct: i.costs.slippagePct, minRewardRisk: null,
            });
            if (!r.supported) sizingFail = r.reason;
            else {
                rrNet = r.rewardRiskNet;
                sizing = { quantity: r.quantity, capitalBase: r.capitalRequiredBase, riskBase: r.riskAtStopBase, binding: r.binding, mandate: i.mandate?.name ?? null, baseCurrency: i.mandate?.baseCurrency ?? i.baseCurrency, violations: r.violations, notes: r.notes };
                if (r.quantity <= 0) sizingFail = `Size rounds to zero (${r.binding ?? 'limits'}): ${r.violations.join('; ') || 'no room in the risk budget, allocation or available cash'}`;
                else if (r.violations.length) sizingFail = r.violations.join('; ');
                if (r.rewardRiskNet !== null && gross !== null && r.rewardRiskNet < minRR && asym.status === 'pass') { asym.status = 'fail'; asym.detail += `; after costs ${r.rewardRiskNet.toFixed(2)} : 1`; }
            }
        }
        add('sizing', 'Position size and capital', sizingFail ? 'fail' : 'pass', sizingFail ?? `${sizing!.quantity} units, ${sizing!.capitalBase.toFixed(0)} ${sizing!.baseCurrency} capital, estimated risk ${sizing!.riskBase.toFixed(0)} ${sizing!.baseCurrency} (binding: ${sizing!.binding})`);
    }
    if (buying) {
        if (i.mandate) {
            add('mandate', 'Mandate', i.mandate.violations.length ? 'fail' : 'pass', `${i.mandate.name} (${i.mandate.environment})${i.mandate.violations.length ? `: ${i.mandate.violations.join('; ')}` : ''}`);
            if (sizing && i.mandate.maxAggregateRiskBase !== null) {
                const after = i.mandate.aggregateRiskBase + sizing.riskBase;
                add('aggregate_risk', 'Aggregate risk limit', after <= i.mandate.maxAggregateRiskBase ? 'pass' : 'fail', `${after.toFixed(0)} after this position vs limit ${i.mandate.maxAggregateRiskBase.toFixed(0)} ${i.mandate.baseCurrency}${i.mandate.riskUnknown.length ? `; ${i.mandate.riskUnknown.length} holding(s) without a stop are not counted` : ''}`);
            }
        } else add('mandate', 'Mandate', 'warn', i.mandateNote ?? 'No mandate admits this instrument: sized from the strategy profile and uncommitted cash');
    }

    // ---- Duplicates ----
    let duplicateOf: string | null = null;
    for (const r of i.openRecommendations) {
        if (r.action !== d.action || Date.parse(r.reviewDate) < i.now.getTime()) continue;
        if (near(r.entryLow, entryLow) && near(r.entryHigh, entryHigh) && near(r.stop, method === 'stop_loss' ? d.risk.stop : null)) { duplicateOf = r.id; break; }
    }
    add('duplicate', 'Not a duplicate', duplicateOf ? 'fail' : 'pass', duplicateOf ? `Same action and levels as open recommendation ${duplicateOf.slice(-6)}` : i.openRecommendations.length ? `${i.openRecommendations.length} earlier recommendation(s) for this instrument; this one supersedes them` : 'No open recommendation for this instrument');

    // ---- Bear case ----
    if (i.bear) add('bear_case', 'Independent bear-case review', i.bear.verdict === 'thesis_rejected' ? 'fail' : i.bear.verdict === 'thesis_holds' ? 'pass' : 'warn', `${i.bear.verdict.replace(/_/g, ' ')}${i.bear.challenges.filter((c) => c.severity === 'high').length ? `; ${i.bear.challenges.filter((c) => c.severity === 'high').length} high-severity challenge(s)` : ''}`);
    else if (buying) add('bear_case', 'Independent bear-case review', 'warn', 'Not run');

    // ---- Anchoring and verification ----
    const unanchored = [entryAnchored === false ? 'entry' : null, stopAnchored === false ? 'stop' : null, ...targetsAnchored.map((a, k) => (a === false ? `target ${k + 1}` : null))].filter(Boolean) as string[];
    if (buying) add('levels', 'Levels anchored to evidence', unanchored.length ? 'warn' : 'pass', unanchored.length ? `${unanchored.join(', ')} not near any cited level, moving average, 52-week bound, plan level or ATR multiple of the price` : 'Entry, stop and targets sit near levels in the evidence');
    if (i.flags.length) add('verification', 'Citations and figures verified', 'warn', `${i.flags.length} correction(s): see verification notes`);

    // ---- Decide ----
    let action: Action = d.action;
    let status: ProposalStatus;
    const failed = (id: string) => checks.some((c) => c.id === id && c.status === 'fail');
    if (!buying) {
        if (['reduce', 'exit', 'review_stop'].includes(d.action)) {
            if (identity.status === 'fail' || fresh.status === 'fail') { action = 'insufficient_evidence'; status = 'downgraded'; reasons.push('Price or identity not verified'); }
            else status = 'actionable';
        } else status = d.action === 'wait_for_entry' ? 'conditional' : 'informational';
    } else if (identity.status === 'fail' || fresh.status === 'fail') { action = 'insufficient_evidence'; status = 'downgraded'; reasons.push(identity.status === 'fail' ? identity.detail : fresh.detail); }
    else if (!typeOk) { action = 'no_action'; status = 'rejected'; reasons.push('Unsupported instrument type'); }
    else if (duplicateOf) { status = 'rejected'; reasons.push('Duplicate of an open recommendation'); }
    else if (i.bear?.verdict === 'thesis_rejected') { action = 'no_action'; status = 'downgraded'; reasons.push('The independent bear-case review rejected the thesis'); }
    else if (riskCheck.status === 'fail' || asym.status === 'fail' || edgeCheck.status === 'fail') {
        action = 'no_action'; status = 'downgraded';
        if (riskCheck.status === 'fail') reasons.push(`Risk management: ${riskCheck.detail}`);
        if (asym.status === 'fail') reasons.push(`Reward to risk: ${asym.detail}`);
        if (edgeCheck.status === 'fail') reasons.push(`Edge: ${edgeCheck.detail}`);
    } else if (failed('sizing') || failed('mandate') || failed('aggregate_risk')) { action = 'wait_for_entry'; status = 'downgraded'; reasons.push(checks.filter((c) => ['sizing', 'mandate', 'aggregate_risk'].includes(c.id) && c.status === 'fail').map((c) => c.detail).join('; ')); }
    else {
        const conditions: string[] = [];
        if (priceOutsideEntry) { action = 'wait_for_entry'; conditions.push(priceOutsideEntry); }
        if (i.bear?.verdict === 'thesis_weakened') conditions.push('the bear-case review found the thesis weakened');
        if (i.bear?.verdict === 'insufficient_evidence') conditions.push('the bear-case review lacked evidence');
        if (!i.bear) conditions.push('no independent bear-case review');
        if (unanchored.length) conditions.push(`check the ${unanchored.join(', ')}: not anchored to evidence`);
        if (i.price.demo) conditions.push('prices are DEMO data');
        if (d.confirmation.length) conditions.push(`confirmation: ${d.confirmation.join('; ')}`);
        status = conditions.length ? 'conditional' : 'actionable';
        reasons.push(...conditions);
    }
    if (i.demoAnalysis) { reasons.unshift('DEMO analysis (no AI model was used): for testing the workflow only'); if (status === 'actionable') status = 'conditional'; }

    const principles = { riskManagement: riskCheck, asymmetry: asym, edge: edgeCheck };
    const reviewDate = new Date(i.now.getTime() + d.reviewInDays * DAY).toISOString();
    const expiresAt = new Date(i.now.getTime() + Math.min(d.reviewInDays, buying ? EXPIRY_DAYS[d.timeframe] : d.reviewInDays) * DAY).toISOString();
    const evidenceIds = [...new Set([...i.findings.flatMap((f) => f.evidenceIds), ...d.edge.evidenceIds, ...d.entry.evidenceIds, ...d.risk.evidenceIds, ...d.targets.flatMap((t) => t.evidenceIds), ...d.catalysts.flatMap((c) => c.evidenceIds), ...(i.bear?.challenges.flatMap((c) => c.evidenceIds) ?? [])])];
    const valueAfter = sizing && i.portfolioValueBase ? ((i.holding?.valueBase ?? 0) + sizing.capitalBase) / i.portfolioValueBase : null;

    return {
        schemaVersion: PROPOSAL_SCHEMA_VERSION,
        createdAt: i.now.toISOString(),
        instrument: i.instrument,
        price: i.price,
        proposedAction: d.action,
        action,
        status,
        statusReasons: reasons,
        strategy: d.strategy,
        timeframe: d.timeframe,
        thesis: d.thesis,
        analyses: i.analyses,
        bullCase: d.bullCase,
        bearCase: i.bear ? { summary: i.bear.summary, verdict: i.bear.verdict, challenges: i.bear.challenges } : null,
        catalysts: d.catalysts,
        entry: { low: entryLow, high: entryHigh, basis: d.entry.basis, evidenceIds: d.entry.evidenceIds, anchored: entryAnchored },
        confirmation: d.confirmation,
        risk: { method, stop: method === 'stop_loss' ? d.risk.stop : null, basis: d.risk.basis, evidenceIds: d.risk.evidenceIds, anchored: stopAnchored, assumedDrawdown, estimatedLossBase: sizing?.riskBase ?? null, note: method === 'stop_loss' ? STOP_NOTE : method === 'position_size_only' ? 'The whole position value is treated as at risk.' : method === 'thesis_review' ? `Sized as if the position could fall ${assumedDrawdown !== null ? pct(assumedDrawdown) : ''} before the thesis is reviewed; there is no stop order, so the actual loss can be larger.` : 'No risk method.' },
        targets: d.targets.map((t, k) => ({ price: t.price, scenario: t.scenario, basis: t.basis, evidenceIds: t.evidenceIds, anchored: targetsAnchored[k] ?? undefined })),
        rewardRisk: { gross, net: rrNet, minimum: buying ? minRR : null, basis: gross !== null ? `(${baseTarget} − ${entryRef}) / (${entryRef} − ${perUnitStop!.toFixed(2)})` : 'not computed' },
        sizing,
        exposure: { quantity: i.holding?.quantity ?? 0, valueBase: i.holding?.valueBase ?? null, weight: i.holding?.weight ?? null },
        portfolioImpact: buying ? { weightAfter: valueAfter, uncommittedCashAfterBase: sizing && i.uncommittedCashBase !== null ? i.uncommittedCashBase - sizing.capitalBase : null, note: sizing ? 'Illustrative: if filled at the top of the entry range' : 'Size not computed' } : null,
        invalidation: d.invalidation,
        reviewDate,
        expiresAt,
        edge: { claim: d.edge.claim, evidenceIds: d.edge.evidenceIds, status: edgeStatus, basis: edgeBasis },
        principles,
        findings: i.findings,
        uncertainty: d.uncertainty,
        missingInformation: [...new Set([...d.missingInformation, ...(i.bear?.missingInformation ?? [])])],
        evidenceIds,
        checks,
        flags: i.flags,
    };
}
