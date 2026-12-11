'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Sparkles } from 'lucide-react';
import { startResearch } from '@/lib/actions/research.actions';

// Starts single-asset research and opens its progress on the AI Research page.
export default function ResearchButton({ symbol, label = 'Research with AI', className = 'btn btn-ghost h-8', mode = 'asset' }: { symbol: string; label?: string; className?: string; mode?: 'asset' | 'stop_review' }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    return (
        <button type="button" className={className} disabled={busy} data-testid={`research-${symbol}`} onClick={async () => {
            setBusy(true);
            const r = await startResearch({ mode, symbol });
            setBusy(false);
            if (r.ok) router.push(`/research?job=${r.id}`);
            else { toast.error(r.error); if (r.jobId) router.push(`/research?job=${r.jobId}`); }
        }}>
            <Sparkles className="size-3.5" />{busy ? 'Starting…' : label}
        </button>
    );
}
