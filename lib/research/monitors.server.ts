// Monitors: run a saved theme's checks, store the finding, alert when a threshold is crossed, and expose recent
// findings to briefings and the strategist as evidence. Threshold results are deterministic; the optional summary
// comes from the model assigned to the "monitor" task.

import { connectToDatabase } from '@/database/mongoose';
import { monitorModel, type IMonitor } from '@/database/models/monitor.model';
import { monitorFindingModel } from '@/database/models/monitor-finding.model';
import { marketSeries } from '@/lib/research/connectors/markets';
import { fredSeries, FRED_SERIES, type FredSeriesId } from '@/lib/research/connectors/fred';
import { companyNews } from '@/lib/research/connectors/finnhub';
import { makeEvidence, mergeSets, type Evidence, type EvidenceSet } from '@/lib/research/evidence';
import { evaluateThreshold } from '@/lib/research/monitor-templates';
import { assignmentFor, callStructured, getAiSettings } from '@/lib/ai/client.server';
import { AnalysisSchema } from '@/lib/research/task-schemas';
import { systemPrompt, userMessage } from '@/lib/research/prompts';
import { demoAnalysis } from '@/lib/research/demo';
import { verifyFindings } from '@/lib/research/verify';
import { notifyUser } from '@/lib/research/notify.server';

export async function runMonitor(userId: string, monitorId: string, o: { now?: Date; force?: boolean; summarise?: boolean } = {}) {
    const db = await connectToDatabase();
    const m = await monitorModel(db).findOne({ _id: monitorId, userId }).lean<IMonitor>();
    if (!m) throw new Error('Monitor not found');
    const now = o.now ?? new Date();
    const fredIds = m.macroSeries.filter((s): s is FredSeriesId => s in FRED_SERIES);
    const thresholdSymbols = m.thresholds.filter((t) => t.source !== 'fred').map((t) => t.series);
    const [mk, fred] = await Promise.all([
        marketSeries([...new Set([...m.symbols, ...thresholdSymbols])].slice(0, 20), { now, force: o.force }),
        fredSeries([...new Set([...fredIds, ...m.thresholds.filter((t) => t.source === 'fred').map((t) => t.series as FredSeriesId)])], { now, force: o.force }),
    ]);
    const sets: EvidenceSet[] = [mk, fred];
    if (m.sources.news) for (const s of m.symbols.filter((x) => /^[A-Z]{1,5}$/.test(x)).slice(0, 3)) sets.push(await companyNews(s, { now, days: 7, force: o.force }));
    const all = mergeSets(...sets);

    const thresholds = m.thresholds.map((t) => {
        let value: number | null = null;
        let asOf: string | null = null;
        if (t.source === 'fred') {
            const obs = fred.series[t.series as FredSeriesId];
            const e = fred.items.find((x) => (x.data as { series?: string })?.series === t.series);
            const d = e?.data as { latest?: number; change1m?: number | null; change3m?: number | null } | undefined;
            value = t.metric === 'level' ? d?.latest ?? null : t.metric === 'change1m' ? d?.change1m ?? null : t.metric === 'change3m' ? d?.change3m ?? null : null;
            asOf = obs?.length ? obs[obs.length - 1].d : null;
        } else {
            const s = mk.stats[t.series];
            value = !s ? null : t.metric === 'level' ? s.last : t.metric === 'change1m' ? s.change1m : t.metric === 'change3m' ? s.change3m : s.drawdownFrom52wHigh;
            asOf = s?.lastDate ?? null;
        }
        const r = evaluateThreshold(t, value);
        return { id: t.id, label: t.label, series: t.series, value: r.value, hit: r.hit, asOf };
    });

    let summary: string | null = null;
    let provider: string | null = null;
    let demo = false;
    const settings = await getAiSettings(userId);
    const assigned = assignmentFor(settings, 'monitor');
    if (o.summarise !== false && assigned) {
        try {
            const res = await callStructured({
                userId, task: 'monitor', system: systemPrompt('monitor', settings.principles, m.prompt ? `Monitor instructions from the user: ${m.prompt.slice(0, 1500)}` : ''),
                user: userMessage({ today: now.toISOString().slice(0, 10), header: `MONITOR: ${m.name}. Thresholds: ${thresholds.map((t) => `${t.label}: ${t.hit ? 'CROSSED' : 'not crossed'} (value ${t.value ?? 'n/a'})`).join('; ')}`, evidence: all.items, gaps: all.gaps, question: 'Summarise what changed and what deserves attention.' }),
                schema: AnalysisSchema, schemaName: 'monitor_summary', forbidden: [], demo: () => demoAnalysis(`monitor ${m.name}`, all.items), settings,
            });
            const known = new Map(all.items.map((e) => [e.id, e]));
            const flags: string[] = [];
            const findings = verifyFindings(res.value.findings, known, 'monitor summary', flags);
            summary = [res.value.summary, ...findings.map((f) => `- ${f.statement}`)].join('\n');
            provider = `${res.meta.provider}/${res.meta.model}`;
            demo = res.meta.demo;
        } catch (e) {
            summary = `Summary unavailable: ${(e as Error).message.slice(0, 200)}`;
        }
    }
    const hits = thresholds.filter((t) => t.hit);
    const finding = await monitorFindingModel(db).create({ userId, monitorId: String(m._id), monitorName: m.name, at: now, thresholds, summary, provider, demo, evidence: all.items, gaps: all.gaps, alerted: false });
    await monitorModel(db).updateOne({ _id: m._id }, { $set: { lastRunAt: now } });
    if (hits.length && (m.alerts.email || m.alerts.desktop)) {
        const sent = await notifyUser(userId, { title: `Monitor: ${m.name}`, body: hits.map((h) => `${h.label} (value ${h.value?.toFixed(4) ?? 'n/a'}, ${h.asOf ?? ''})`).join('\n'), url: '/research/monitors', channels: { email: m.alerts.email, desktop: m.alerts.desktop } });
        if (sent) await monitorFindingModel(db).collection.updateOne({ _id: finding._id }, { $set: { alerted: true } });
    }
    return { findingId: String(finding._id), hits: hits.length, thresholds, summary };
}

export async function runDueMonitors(userId: string, scope: 'with_briefings' | 'daily' | 'weekly', now = new Date()) {
    const db = await connectToDatabase();
    const ms = await monitorModel(db).find({ userId, enabled: true, schedule: scope }).lean();
    const out: { id: string; ok: boolean; error?: string }[] = [];
    for (const m of ms) {
        try { await runMonitor(userId, String(m._id), { now }); out.push({ id: String(m._id), ok: true }); }
        catch (e) { out.push({ id: String(m._id), ok: false, error: (e as Error).message }); }
    }
    return out;
}

// Recent threshold results of enabled monitors, as evidence (deterministic values only; model summaries are not
// fed back to models as evidence).
export async function monitorFindingsEvidence(userId: string, now = new Date()): Promise<EvidenceSet> {
    const db = await connectToDatabase();
    const enabled = await monitorModel(db).find({ userId, enabled: true }, { _id: 1, name: 1 }).lean();
    if (!enabled.length) return { items: [], gaps: [] };
    const since = new Date(now.getTime() - 3 * 86_400_000);
    const items: Evidence[] = [];
    const gaps: EvidenceSet['gaps'] = [];
    for (const m of enabled) {
        const f = await monitorFindingModel(db).findOne({ userId, monitorId: String(m._id), at: { $gte: since } }).sort({ at: -1 }).lean();
        if (!f) { gaps.push({ source: 'Monitors', topic: m.name, reason: 'no run in the last three days' }); continue; }
        items.push(makeEvidence({ key: `monitor:${f._id}`, kind: 'monitor', title: `Monitor "${f.monitorName}": ${f.thresholds.filter((t) => t.hit).length} of ${f.thresholds.length} threshold(s) crossed`, publisher: 'Market Wizards Terminal monitor', url: null, publishedAt: f.at.toISOString(), eventDate: f.at.toISOString().slice(0, 10), retrievedAt: f.at.toISOString(), cache: 'cached', structured: true, data: { thresholds: f.thresholds }, excerpt: null }));
    }
    return { items, gaps };
}
