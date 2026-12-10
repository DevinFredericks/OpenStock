import type { AllocationSlice } from '@/lib/terminal/calc';
import { money, percent } from '@/lib/terminal/format';

// Horizontal bars of portfolio weight. Only priced, converted positions are included; the caller says so.
export default function AllocationBars({ slices, base, labels, limit = 8 }: { slices: AllocationSlice[]; base: string; labels?: Record<string, string>; limit?: number }) {
    if (slices.length === 0) return <p className="p-4 text-[13px] text-faint">No priced positions yet.</p>;
    return (
        <ul className="flex flex-col gap-2.5 p-4">
            {slices.slice(0, limit).map((s) => (
                <li key={s.key} className="flex flex-col gap-1">
                    <div className="flex items-baseline justify-between gap-2 text-[13px]">
                        <span className="truncate font-medium text-foreground">{labels?.[s.key] ?? s.key}</span>
                        <span className="num shrink-0 text-faint">{money(s.value, base, { compact: true })} · <span className="text-foreground">{percent(s.weight)}</span></span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-hover">
                        <div className={s.value < 0 ? 'h-full rounded-full bg-down' : 'h-full rounded-full bg-brand'} style={{ width: `${Math.max(1, s.weight * 100)}%` }} />
                    </div>
                </li>
            ))}
        </ul>
    );
}
