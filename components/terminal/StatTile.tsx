import React from 'react';
import { cn } from '@/lib/utils';

// One number with a label and an optional note underneath (partial totals, timestamps).
export default function StatTile({ label, value, note, tone, badge }: { label: string; value: React.ReactNode; note?: React.ReactNode; tone?: string; badge?: React.ReactNode }) {
    return (
        <div className="card flex min-w-0 flex-col gap-1.5 p-4">
            <div className="flex items-center justify-between gap-2">
                <span className="kicker">{label}</span>
                {badge}
            </div>
            <span className={cn('num truncate text-[22px] font-bold tracking-tight text-foreground', tone)}>{value}</span>
            {note && <span className="text-[12px] text-faint">{note}</span>}
        </div>
    );
}
