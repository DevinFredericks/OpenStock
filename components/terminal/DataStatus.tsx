'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { DATA_STATUS_LABELS } from '@/lib/terminal/freshness';
import type { DataStatus, PriceSource } from '@/lib/terminal/types';

const TONE: Record<DataStatus, string> = {
    realtime: 'text-up',
    delayed: 'text-faint',
    stale: 'text-warn',
    unavailable: 'text-down',
};

const SOURCE_LABEL: Record<PriceSource, string> = { finnhub: 'Finnhub', yahoo: 'Yahoo', manual: 'Manual mark', ibkr: 'IBKR', none: '' };

// "Delayed · Dec 10, 3:59 PM · Finnhub". The time is formatted after mount, in the viewer's time zone.
export default function DataStatusLabel({ status, asOf, source, className }: { status: DataStatus; asOf?: string | null; source?: PriceSource; className?: string }) {
    const [when, setWhen] = useState<string | null>(null);
    useEffect(() => {
        setWhen(asOf ? new Date(asOf).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null);
    }, [asOf]);
    const parts = [DATA_STATUS_LABELS[status], when, source && SOURCE_LABEL[source]].filter(Boolean);
    return (
        <span className={cn('inline-flex items-center gap-1.5 text-[11.5px]', TONE[status], className)} title={asOf ? `As of ${asOf}` : 'No timestamp'}>
            {status === 'realtime' && <span className="live-dot" />}
            {parts.join(' · ')}
        </span>
    );
}

// A timestamp in the viewer's time zone, rendered after mount.
export function LocalTime({ iso, fallback = '—' }: { iso: string | null | undefined; fallback?: string }) {
    const [s, setS] = useState<string | null>(null);
    useEffect(() => {
        setS(iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : null);
    }, [iso]);
    return <span suppressHydrationWarning>{s ?? (iso ? '' : fallback)}</span>;
}
