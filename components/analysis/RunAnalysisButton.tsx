'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Play } from 'lucide-react';
import { getRunProgress, runAnalysisNow } from '@/lib/actions/analysis.actions';

// Starts a manual analysis run and shows its progress until it finishes. The run itself happens on the server and
// continues if this page is closed.
export default function RunAnalysisButton({ runningId }: { runningId?: string | null }) {
    const router = useRouter();
    const [runId, setRunId] = useState<string | null>(runningId ?? null);
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
    const timer = useRef<ReturnType<typeof setInterval> | null>(null);

    useEffect(() => {
        if (!runId) return;
        const poll = async () => {
            const r = await getRunProgress(runId);
            if (!r) return;
            setProgress(r.progress);
            if (r.status !== 'running') {
                if (timer.current) clearInterval(timer.current);
                setRunId(null);
                setProgress(null);
                if (r.status === 'failed') toast.error(`Analysis failed: ${r.failures[0] ?? 'unknown error'}`);
                else toast.success(`Analysis ${r.status === 'partial' ? 'finished with gaps' : 'finished'}: ${r.counts.evaluated ?? 0} of ${r.counts.instruments ?? 0} evaluated`);
                router.refresh();
            }
        };
        void poll();
        timer.current = setInterval(poll, 1500);
        return () => { if (timer.current) clearInterval(timer.current); };
    }, [runId, router]);

    const start = async () => {
        const r = await runAnalysisNow();
        if (r.ok) setRunId(r.id);
        else if (r.runningId) { toast.message('A run is already in progress'); setRunId(r.runningId); }
        else toast.error(r.error);
    };

    return (
        <button type="button" className="btn btn-primary" onClick={() => void start()} disabled={!!runId} aria-live="polite">
            <Play />
            {runId ? `Running… ${progress && progress.total ? `${progress.done}/${progress.total}` : ''}` : 'Run analysis now'}
        </button>
    );
}
