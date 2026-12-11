'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { RotateCcw, Square } from 'lucide-react';
import { cancelResearch, getResearchJob, retryResearch } from '@/lib/actions/research.actions';

type Job = NonNullable<Awaited<ReturnType<typeof getResearchJob>>>;
const DONE = ['complete', 'incomplete', 'failed', 'cancelled', 'interrupted'];
const TONE: Record<string, string> = { complete: 'text-up', incomplete: 'text-warn', failed: 'text-down', cancelled: 'text-muted-foreground', interrupted: 'text-warn', running: 'text-brand-ink' };

// Live progress of a research or briefing job. The job runs on the server and continues if this page is closed.
export default function JobProgress({ jobId, reportBase = '/research' }: { jobId: string; reportBase?: string }) {
    const router = useRouter();
    const [job, setJob] = useState<Job | null>(null);
    const [id, setId] = useState(jobId);

    useEffect(() => {
        let stop = false;
        let timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            const j = await getResearchJob(id).catch(() => null);
            if (stop) return;
            setJob(j);
            if (j && DONE.includes(j.status)) { router.refresh(); return; }
            timer = setTimeout(poll, 1500);
        };
        void poll();
        return () => { stop = true; clearTimeout(timer); };
    }, [id, router]);

    if (!job) return <p className="text-[13px] text-muted-foreground" data-testid="job-progress">Loading job…</p>;
    const pct = job.progress.total ? Math.round((job.progress.done / job.progress.total) * 100) : 0;
    return (
        <div className="space-y-3" data-testid="job-progress" data-status={job.status}>
            <div className="flex flex-wrap items-center gap-3">
                <span className={`font-semibold ${TONE[job.status] ?? ''}`}>{job.status === 'running' ? `Running… ${job.progress.done}/${job.progress.total} steps` : job.status === 'incomplete' ? 'Finished INCOMPLETE (some required steps failed)' : job.status[0].toUpperCase() + job.status.slice(1)}</span>
                {job.status === 'running' && (
                    <button type="button" className="btn btn-ghost h-8" disabled={job.cancelRequested} onClick={async () => { const r = await cancelResearch(job.id); if (!r.ok) toast.error(r.error); }}>
                        <Square className="size-3.5" />{job.cancelRequested ? 'Cancelling…' : 'Cancel'}
                    </button>
                )}
                {['failed', 'interrupted', 'cancelled', 'incomplete'].includes(job.status) && (
                    <button type="button" className="btn btn-ghost h-8" onClick={async () => { const r = await retryResearch(job.id); if (r.ok) { setId(r.id); setJob(null); } else toast.error(r.error); }}>
                        <RotateCcw className="size-3.5" />Retry
                    </button>
                )}
                {job.reportId && <Link className="btn btn-primary h-8" href={`${reportBase}/${job.reportId}`}>Open {job.kind === 'briefing' ? 'briefing' : 'report'}</Link>}
            </div>
            {job.status === 'running' && <div className="h-1.5 w-full overflow-hidden rounded bg-muted"><div className="h-full bg-brand transition-all" style={{ width: `${pct}%` }} /></div>}
            {job.error && <p className="text-[13px] text-down">{job.error}</p>}
            <ol className="grid gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-2">
                {job.steps.map((s) => (
                    <li key={s.id} className="flex items-baseline gap-2">
                        <span className={s.status === 'done' ? 'text-up' : s.status === 'failed' ? 'text-down' : s.status === 'running' ? 'text-brand-ink' : 'text-muted-foreground'}>{s.status === 'done' ? '✓' : s.status === 'failed' ? '✕' : s.status === 'running' ? '…' : '·'}</span>
                        <span>{s.label}{s.detail ? <span className="text-muted-foreground"> · {s.detail}</span> : null}{!s.required && s.status === 'failed' ? <span className="text-muted-foreground"> (optional)</span> : null}</span>
                    </li>
                ))}
            </ol>
            {job.log.length > 1 && (
                <details className="text-[12px]">
                    <summary className="cursor-pointer text-muted-foreground">Log ({job.log.length})</summary>
                    <ul className="mt-1 space-y-0.5 font-mono">{job.log.slice(-30).map((l, i) => <li key={i} className={l.level === 'error' ? 'text-down' : l.level === 'warn' ? 'text-warn' : ''}>{l.at.slice(11, 19)} {l.message}</li>)}</ul>
                </details>
            )}
        </div>
    );
}
