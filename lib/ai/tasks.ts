// Research task identifiers shared by settings, usage and the pipeline. Safe for client components.
export const TASK_IDS = ['fundamental', 'technical', 'macro', 'catalyst', 'portfolio', 'discovery', 'bear', 'strategist', 'monitor', 'custom'] as const;
export type TaskId = (typeof TASK_IDS)[number];

export const TASK_LABELS: Record<TaskId, string> = {
    fundamental: 'Fundamental analysis',
    technical: 'Technical interpretation',
    macro: 'Macro and market regime',
    catalyst: 'Catalysts and news',
    portfolio: 'Portfolio review',
    discovery: 'Opportunity discovery',
    bear: 'Bear-case review',
    strategist: 'Chief investment strategist',
    monitor: 'Monitor summaries',
    custom: 'Custom questions',
};

export const DEPTHS = ['quick', 'comprehensive'] as const;
export type Depth = (typeof DEPTHS)[number];

export const DEFAULT_PRINCIPLES = [
    'Risk management: every position has a defined way to limit or size its downside, within the mandate limits.',
    'Asymmetric reward-to-risk: the plausible upside must clearly exceed the downside at the planned risk.',
    'A demonstrable edge: a specific, evidenced reason the market may be mispricing this, not just a lower price.',
];
