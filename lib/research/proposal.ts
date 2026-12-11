// Investment proposal, schema version proposal-1. The model drafts the judgement (thesis, levels, edge, risk
// method); everything numeric about the portfolio (price, size, capital, exposure, reward-to-risk) is computed by the
// terminal, and the validator decides what the proposal may be shown as. Pure; safe in client components.

export const PROPOSAL_SCHEMA_VERSION = 'proposal-1';

export const ACTIONS = ['initiate', 'increase', 'hold', 'wait_for_entry', 'review_stop', 'reduce', 'exit', 'avoid', 'insufficient_evidence', 'no_action'] as const;
export type Action = (typeof ACTIONS)[number];
export const ACTION_LABELS: Record<Action, string> = {
    initiate: 'Initiate', increase: 'Increase', hold: 'Hold', wait_for_entry: 'Wait for entry', review_stop: 'Review stop', reduce: 'Reduce', exit: 'Exit',
    avoid: 'Avoid', insufficient_evidence: 'Insufficient evidence', no_action: 'No action',
};
export const BUYING_ACTIONS: Action[] = ['initiate', 'increase'];

// How downside is limited. A stop is an order that may fill below its trigger (gaps, fast markets): the estimate at
// the stop is never a guaranteed maximum loss.
export const RISK_METHODS = ['stop_loss', 'position_size_only', 'thesis_review', 'none'] as const;
export type RiskMethod = (typeof RISK_METHODS)[number];
export const RISK_METHOD_LABELS: Record<RiskMethod, string> = {
    stop_loss: 'Stop-loss level',
    position_size_only: 'Position size only (the whole position is treated as at risk)',
    thesis_review: 'Thesis review with an assumed drawdown',
    none: 'None given',
};

export const TIMEFRAMES = ['swing', 'position', 'long_term'] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export type ProposalStatus = 'actionable' | 'conditional' | 'downgraded' | 'rejected' | 'informational';
export const STATUS_LABELS: Record<ProposalStatus, string> = {
    actionable: 'Actionable: all checks passed',
    conditional: 'Conditional: actionable only once the stated conditions are met',
    downgraded: 'Downgraded by the validator',
    rejected: 'Rejected by the validator',
    informational: 'For information (no new capital)',
};

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'na';
export type Check = { id: string; label: string; status: CheckStatus; detail: string };

export type Finding = { statement: string; type: 'fact' | 'interpretation' | 'scenario'; evidenceIds: string[]; stance: 'supports' | 'challenges' | 'neutral'; flags?: string[] };

export type Level = { price: number | null; basis: string; evidenceIds: string[]; anchored?: boolean };

export type Proposal = {
    schemaVersion: typeof PROPOSAL_SCHEMA_VERSION;
    createdAt: string;
    instrument: { symbol: string; name: string; exchange: string | null; currency: string | null; assetType: string; sector: string | null; instrumentId: string | null };
    price: { value: number | null; date: string | null; source: string | null; status: string; ageDays: number | null; demo: boolean };
    proposedAction: Action; // what the model proposed
    action: Action; // after validation
    status: ProposalStatus;
    statusReasons: string[];
    strategy: string;
    timeframe: Timeframe;
    thesis: string;
    analyses: { fundamental: string | null; technical: string | null; catalysts: string | null; macro: string | null };
    bullCase: string;
    bearCase: { summary: string; verdict: string; challenges: { statement: string; severity: string; evidenceIds: string[] }[] } | null;
    catalysts: { event: string; date: string | null; evidenceIds: string[] }[];
    entry: { low: number | null; high: number | null; basis: string; evidenceIds: string[]; anchored: boolean | null };
    confirmation: string[];
    risk: { method: RiskMethod; stop: number | null; basis: string; evidenceIds: string[]; anchored: boolean | null; assumedDrawdown: number | null; estimatedLossBase: number | null; note: string };
    targets: (Level & { scenario: string })[];
    rewardRisk: { gross: number | null; net: number | null; minimum: number | null; basis: string };
    sizing: { quantity: number; capitalBase: number; riskBase: number; binding: string | null; mandate: string | null; baseCurrency: string; violations: string[]; notes: string[] } | null;
    exposure: { quantity: number; valueBase: number | null; weight: number | null };
    portfolioImpact: { weightAfter: number | null; uncommittedCashAfterBase: number | null; note: string } | null;
    invalidation: string[];
    reviewDate: string;
    expiresAt: string;
    edge: { claim: string; evidenceIds: string[]; status: 'hypothesis' | 'demonstrated' | 'missing'; basis: string };
    principles: { riskManagement: Check; asymmetry: Check; edge: Check };
    findings: Finding[];
    uncertainty: string[];
    missingInformation: string[];
    evidenceIds: string[];
    checks: Check[];
    flags: string[]; // verification notes: removed citations, unverified numbers, unanchored levels, injection
};
