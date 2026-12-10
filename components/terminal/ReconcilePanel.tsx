'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { mergeManualPosition, unmergeManualPosition } from '@/lib/actions/ibkr.actions';
import type { ReconcileView } from '@/lib/ibkr/view.server';
import { cn } from '@/lib/utils';

// Links manual positions to the matching IBKR position so a holding isn't counted twice. Nothing is merged
// without a click; the manual record is kept as history and can be unlinked.
export default function ReconcilePanel({ view }: { view: ReconcileView }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const go = async (fn: () => Promise<{ ok: true; message?: string } | { ok: false; error: string }>) => {
        setBusy(true);
        const r = await fn();
        setBusy(false);
        if (r.ok) toast.success(r.message ?? 'Done'); else toast.error(r.error);
        router.refresh();
    };
    return (
        <div className="flex flex-col divide-y divide-line text-[13px]">
            {view.candidates.map((c) => (
                <div key={c.manualId} className="flex flex-col gap-2 p-4">
                    <p><span className="pill h-5 px-1.5 text-[10.5px]">Manual</span> <span className="text-foreground">{c.manualLabel}</span></p>
                    <ul className="flex flex-col gap-1.5">
                        {c.matches.map((m) => (
                            <li key={m.brokerId} className="flex flex-wrap items-center gap-2">
                                <span className="tm-actual">IBKR</span>
                                <span className="text-foreground">{m.label}</span>
                                <span className={cn('pill h-5 px-1.5 text-[10.5px]', m.confidence === 'exact' ? 'is-up' : m.confidence === 'weak' ? 'bg-warn/15 text-warn' : '')}>{m.confidence}</span>
                                <span className="text-[12px] text-faint">{m.reason}{m.quantityDiffers ? ' · quantities differ' : ''}</span>
                                <button type="button" className="btn btn-ghost ml-auto" disabled={busy} onClick={() => void go(() => mergeManualPosition(c.manualId, m.brokerId))}>Link as same holding</button>
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
            {view.merged.map((m) => (
                <div key={m.manualId} className="flex flex-wrap items-center gap-2 p-4 text-faint">
                    <span>{m.label} is linked to its IBKR position and not counted.</span>
                    <button type="button" className="btn btn-ghost ml-auto" disabled={busy} onClick={() => void go(() => unmergeManualPosition(m.manualId))}>Unlink</button>
                </div>
            ))}
        </div>
    );
}
