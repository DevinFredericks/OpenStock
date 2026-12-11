// Markdown export of a research report or briefing. Pure. Every claim keeps its evidence ids; sources are listed
// with publisher, URL and dates at the end.

import type { ReportView } from '@/lib/research/views.server';
import { ACTION_LABELS, RISK_METHOD_LABELS, STATUS_LABELS, type Finding, type Proposal } from '@/lib/research/proposal';

const n = (x: number | null | undefined, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : x.toLocaleString('en-US', { maximumFractionDigits: d }));
const pct = (x: number | null | undefined) => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(1)}%`);
const cite = (ids: string[]) => (ids.length ? ` [${ids.join(', ')}]` : '');
const findings = (fs: Finding[] | undefined) => (fs ?? []).map((f) => `- *${f.type}*: ${f.statement}${cite(f.evidenceIds)}${f.flags?.includes('uncited') ? ' (uncited)' : ''}`).join('\n');

export function proposalMarkdown(p: Proposal, demo: boolean): string {
    const lines = [
        `### ${p.instrument.symbol}: ${ACTION_LABELS[p.action]}${p.action !== p.proposedAction ? ` (proposed: ${ACTION_LABELS[p.proposedAction]})` : ''}${demo ? ' · DEMO' : ''}`,
        `**Status:** ${STATUS_LABELS[p.status]}${p.statusReasons.length ? `\n${p.statusReasons.map((r) => `- ${r}`).join('\n')}` : ''}`,
        `**Price:** ${n(p.price.value)} ${p.instrument.currency ?? ''} on ${p.price.date ?? '–'} (${p.price.source ?? '–'}${p.price.demo ? ', DEMO data' : ''})`,
        `**Strategy:** ${p.strategy} · ${p.timeframe.replace('_', ' ')} · review by ${p.reviewDate.slice(0, 10)} · expires ${p.expiresAt.slice(0, 10)}`,
        `**Thesis:** ${p.thesis}`,
        `**Edge (${p.edge.status}):** ${p.edge.claim || '—'}${cite(p.edge.evidenceIds)}  \n${p.edge.basis}`,
        `**Entry:** ${n(p.entry.low)}–${n(p.entry.high)} (${p.entry.basis})${cite(p.entry.evidenceIds)}`,
        `**Risk:** ${RISK_METHOD_LABELS[p.risk.method]}${p.risk.stop !== null ? ` at ${n(p.risk.stop)}` : ''}. ${p.risk.note}`,
        `**Targets:** ${p.targets.map((t) => `${n(t.price)} (${t.scenario})`).join('; ') || '—'}`,
        `**Reward to risk:** ${p.rewardRisk.gross !== null ? `${n(p.rewardRisk.gross)} : 1` : '—'}${p.rewardRisk.minimum !== null ? ` (minimum ${p.rewardRisk.minimum})` : ''}`,
        p.sizing ? `**Illustrative size:** ${n(p.sizing.quantity, 4)} units · capital ${n(p.sizing.capitalBase, 0)} ${p.sizing.baseCurrency} · estimated risk ${n(p.sizing.riskBase, 0)} ${p.sizing.baseCurrency} (binding: ${p.sizing.binding ?? '–'}${p.sizing.mandate ? `, mandate ${p.sizing.mandate}` : ''})` : '',
        p.portfolioImpact ? `**Portfolio impact:** weight after ${pct(p.portfolioImpact.weightAfter)} · ${p.portfolioImpact.note}` : '',
        `**Principles:** risk ${p.principles.riskManagement.status} · asymmetry ${p.principles.asymmetry.status} · edge ${p.principles.edge.status}`,
        p.bearCase ? `**Bear case (${p.bearCase.verdict.replace(/_/g, ' ')}):** ${p.bearCase.summary}\n${p.bearCase.challenges.map((c) => `- ${c.severity}: ${c.statement}${cite(c.evidenceIds)}`).join('\n')}` : '',
        p.catalysts.length ? `**Catalysts:**\n${p.catalysts.map((c) => `- ${c.event}${c.date ? ` (${c.date})` : ''}${cite(c.evidenceIds)}`).join('\n')}` : '',
        p.invalidation.length ? `**Invalidation:**\n${p.invalidation.map((x) => `- ${x}`).join('\n')}` : '',
        p.findings.length ? `**Findings:**\n${findings(p.findings)}` : '',
        p.missingInformation.length ? `**Missing information:** ${p.missingInformation.join('; ')}` : '',
        `**Checks:**\n${p.checks.map((c) => `- ${c.status.toUpperCase()} ${c.label}: ${c.detail}`).join('\n')}`,
    ];
    return lines.filter(Boolean).join('\n\n');
}

export function reportMarkdown(r: ReportView): string {
    const s = r.sections as Record<string, unknown>;
    const brief = s.briefing as { executiveSummary: string; overnight: Finding[]; keyRisks: Finding[]; reasonsToPreserveCash: string[]; deploymentView: string; limitations: string[] } | undefined;
    const out: string[] = [
        `# ${r.title}`,
        `${r.status === 'complete' ? 'Complete' : `**INCOMPLETE**: ${r.incompleteReason ?? ''}`} · ${r.finishedAt.slice(0, 16).replace('T', ' ')} UTC · ${r.depth}${r.demo ? ' · **DEMO (no AI model)**' : ''} · prompts ${r.promptVersion}`,
        '> Research support, not advice. The terminal is read-only and never places orders. Estimates at stops are not guaranteed maximum losses.',
    ];
    if (r.regime) out.push(`## Market regime\n${(r.regime as { description?: string }).description ?? ''}\n\nRules fired: ${((r.regime as { rulesFired?: string[] }).rulesFired ?? []).join('; ')}`);
    if (brief) {
        out.push(`## Executive summary\n${brief.executiveSummary}`);
        if (brief.overnight.length) out.push(`## Overnight developments\n${findings(brief.overnight)}`);
        if (brief.keyRisks.length) out.push(`## Risks\n${findings(brief.keyRisks)}`);
        if (brief.reasonsToPreserveCash.length) out.push(`## Reasons to preserve cash\n${brief.reasonsToPreserveCash.map((x) => `- ${x}`).join('\n')}`);
        out.push(`## Deployment view\n${brief.deploymentView}`);
    }
    const cap = s.capital as { baseCurrency: string; uncommittedBase: number; committedToBuysBase: number; mandates: { name: string; environment: string; remainingBase: number; fundableNowBase: number }[] } | undefined;
    if (cap) out.push(`## Capital\nUncommitted cash ${n(cap.uncommittedBase, 0)} ${cap.baseCurrency}; committed to pending buys ${n(cap.committedToBuysBase, 0)}.\n${cap.mandates.map((m) => `- ${m.name} (${m.environment}): remaining ${n(m.remainingBase, 0)}, fundable now ${n(m.fundableNowBase, 0)}`).join('\n')}`);
    for (const key of ['macro', 'portfolio'] as const) {
        const a = s[key] as { summary: string; findings: Finding[]; risks: Finding[] } | null | undefined;
        if (a) out.push(`## ${key === 'macro' ? 'Macro' : 'Portfolio review'}\n${a.summary}\n\n${findings(a.findings)}${a.risks.length ? `\n\nRisks:\n${findings(a.risks)}` : ''}`);
    }
    if (r.recommendations.length) out.push(`## Instruments\n\n${r.recommendations.map((x) => proposalMarkdown(x.proposal, x.demo)).join('\n\n---\n\n')}`);
    if (r.discoveries.length) out.push(`## New discoveries (pending your approval)\n${r.discoveries.map((d) => `- **${d.symbol}** (${d.priority}): ${d.reason}${cite(d.evidenceIds)}`).join('\n')}`);
    for (const [k, title] of [['custom', 'Answer'], ['compare', 'Comparison'], ['thesis', 'Thesis review'], ['stopReview', 'Stop review'], ['task', 'Deep dive']] as const) {
        const v = s[k] as Record<string, unknown> | undefined;
        if (!v) continue;
        out.push(`## ${title}\n${(v.answer ?? v.summary ?? v.basis ?? '') as string}\n\n${findings(v.findings as Finding[])}`);
    }
    if (r.previous?.changes.length) out.push(`## Changes since ${r.previous.finishedAt.slice(0, 10)}\n${r.previous.changes.map((c) => `- ${c.symbol}: ${c.before ? ACTION_LABELS[c.before as keyof typeof ACTION_LABELS] : 'new'} → ${c.after ? ACTION_LABELS[c.after as keyof typeof ACTION_LABELS] : 'not covered'}`).join('\n')}`);
    if (r.flags.length) out.push(`## Verification notes\n${r.flags.map((f) => `- ${f}`).join('\n')}`);
    if (r.gaps.length) out.push(`## Limitations and evidence gaps\n${r.gaps.map((g) => `- ${g.source}: ${g.topic}: ${g.reason}`).join('\n')}`);
    out.push(`## Sources\n${r.evidence.map((e) => `- [${e.id}] ${e.title} · ${e.publisher}${e.url ? ` · ${e.url}` : ''}${e.publishedAt ? ` · published ${e.publishedAt.slice(0, 10)}` : ''}${e.eventDate ? ` · as of ${e.eventDate}` : ''} · retrieved ${e.retrievedAt.slice(0, 16).replace('T', ' ')} · ${e.cache}`).join('\n')}`);
    out.push(`## Usage\n${r.usage.calls} model call(s), ${r.usage.cachedCalls} from cache · ${r.usage.inputTokens} input / ${r.usage.outputTokens} output tokens · ${r.usage.costUsd === null ? 'cost unknown (no price set)' : `$${r.usage.costUsd.toFixed(4)}`} · ${r.usage.external ? 'sent to an external provider' : 'local only'}`);
    return out.join('\n\n');
}
