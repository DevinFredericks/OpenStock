'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Sparkles } from 'lucide-react';
import { startResearch } from '@/lib/actions/research.actions';
import type { ResearchMode } from '@/lib/research/engine.server';

const MODES: { id: ResearchMode; label: string; hint: string }[] = [
    { id: 'asset', label: 'Single asset', hint: 'Full proposal for one instrument: evidence, analysis, independent bear case, deterministic validation.' },
    { id: 'watchlist', label: 'Watchlist', hint: 'A proposal for each symbol in a watchlist (capped by "instruments per run" in AI settings).' },
    { id: 'portfolio', label: 'Portfolio', hint: 'Macro and portfolio review, then each holding.' },
    { id: 'thesis', label: 'Thesis review', hint: 'Is the thesis written in one of your plans still valid on current evidence?' },
    { id: 'stop_review', label: 'Stop review', hint: 'Keep, tighten or add a protective stop. Never proposes widening one. You change orders yourself in TWS.' },
    { id: 'compare', label: 'Compare', hint: 'Rank two to six instruments for new capital now.' },
    { id: 'discover', label: 'Discover', hint: 'Screen for strength (not just lower prices) and suggest candidates. Nothing is added to a watchlist until you approve it.' },
    { id: 'custom', label: 'Custom question', hint: 'Ask anything; the answer cites the evidence it used.' },
    { id: 'task', label: 'Deep dive', hint: 'Run one specialist task in depth with fresh data (fundamental, technical, catalysts or macro).' },
];

export type LauncherProps = {
    lists: { id: string; name: string }[];
    plans: { id: string; symbol: string }[];
    defaultMode?: ResearchMode;
    defaultSymbol?: string;
    themes: { key: string; name: string }[];
    disclosure: string;
    depth: 'quick' | 'comprehensive';
};

export default function ResearchLauncher(p: LauncherProps) {
    const router = useRouter();
    const [mode, setMode] = useState<ResearchMode>(p.defaultMode ?? 'asset');
    const [symbol, setSymbol] = useState(p.defaultSymbol ?? '');
    const [symbols, setSymbols] = useState('');
    const [listId, setListId] = useState('starred');
    const [planId, setPlanId] = useState(p.plans[0]?.id ?? '');
    const [question, setQuestion] = useState('');
    const [theme, setTheme] = useState('');
    const [task, setTask] = useState<'fundamental' | 'technical' | 'catalyst' | 'macro'>('fundamental');
    const [depth, setDepth] = useState(p.depth);
    const [force, setForce] = useState(false);
    const [busy, setBusy] = useState(false);
    const m = MODES.find((x) => x.id === mode)!;

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const list = (s: string) => s.split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
        const r = await startResearch({ mode, symbol, symbols: mode === 'compare' || mode === 'custom' ? list(symbols) : undefined, listId, planId, question, theme: theme || undefined, task, depth, force });
        setBusy(false);
        if (r.ok) router.push(`/research?job=${r.id}`);
        else { toast.error(r.error); if (r.jobId) router.push(`/research?job=${r.jobId}`); }
    };

    return (
        <form onSubmit={submit} className="space-y-4" data-testid="research-launcher">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Research mode">
                {MODES.map((x) => (
                    <button key={x.id} type="button" role="tab" aria-selected={mode === x.id} className={`pill h-8 px-3 ${mode === x.id ? 'is-brand' : ''}`} onClick={() => setMode(x.id)}>{x.label}</button>
                ))}
            </div>
            <p className="text-[13px] text-muted-foreground">{m.hint}</p>
            <div className="grid gap-3 sm:grid-cols-3">
                {['asset', 'stop_review', 'task'].includes(mode) && !(mode === 'task' && task === 'macro') && (
                    <label className="tm-field"><span className="form-label">Symbol</span><input className="tm-input" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="AAPL" required aria-label="Symbol" /></label>
                )}
                {mode === 'task' && (
                    <label className="tm-field"><span className="form-label">Task</span>
                        <select className="tm-input" value={task} onChange={(e) => setTask(e.target.value as typeof task)} aria-label="Task">
                            <option value="fundamental">Fundamental</option><option value="technical">Technical</option><option value="catalyst">Catalysts and news</option><option value="macro">Macro and regime</option>
                        </select>
                    </label>
                )}
                {mode === 'watchlist' && (
                    <label className="tm-field"><span className="form-label">List</span>
                        <select className="tm-input" value={listId} onChange={(e) => setListId(e.target.value)} aria-label="Watchlist"><option value="starred">Starred watchlist</option>{p.lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
                    </label>
                )}
                {mode === 'thesis' && (
                    <label className="tm-field"><span className="form-label">Plan</span>
                        <select className="tm-input" value={planId} onChange={(e) => setPlanId(e.target.value)} aria-label="Plan" required>{p.plans.length ? p.plans.map((x) => <option key={x.id} value={x.id}>{x.symbol}</option>) : <option value="">No plans</option>}</select>
                    </label>
                )}
                {(mode === 'compare' || mode === 'custom') && (
                    <label className="tm-field sm:col-span-2"><span className="form-label">{mode === 'compare' ? 'Symbols (2–6)' : 'Symbols (optional, up to 4)'}</span><input className="tm-input" value={symbols} onChange={(e) => setSymbols(e.target.value)} placeholder="MSFT, GOOGL, AMZN" aria-label="Symbols" required={mode === 'compare'} /></label>
                )}
                {mode === 'discover' && (
                    <label className="tm-field"><span className="form-label">Theme</span>
                        <select className="tm-input" value={theme} onChange={(e) => setTheme(e.target.value)} aria-label="Theme"><option value="">Your sectors and interests</option>{p.themes.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}</select>
                    </label>
                )}
                {!['discover', 'task'].includes(mode) && (
                    <label className="tm-field"><span className="form-label">Depth</span>
                        <select className="tm-input" value={depth} onChange={(e) => setDepth(e.target.value as typeof depth)} aria-label="Depth"><option value="quick">Quick (strategist + bear case)</option><option value="comprehensive">Comprehensive (specialists + macro)</option></select>
                    </label>
                )}
            </div>
            {mode === 'custom' && (
                <label className="tm-field"><span className="form-label">Question</span><textarea className="tm-input min-h-20" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={2000} required aria-label="Question" placeholder="How exposed is my portfolio to a stronger dollar?" /></label>
            )}
            <div className="flex flex-wrap items-center gap-4">
                <button type="submit" className="btn btn-primary" disabled={busy}><Sparkles />{busy ? 'Starting…' : 'Run research'}</button>
                <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />Refresh all data (ignore caches; uses more requests)</label>
            </div>
            <p className="tm-hint">{p.disclosure}</p>
        </form>
    );
}
