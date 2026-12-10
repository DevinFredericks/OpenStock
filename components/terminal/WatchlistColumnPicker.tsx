'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Columns3 } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { saveWatchlistColumns } from '@/lib/actions/terminal.actions';
import { WATCHLIST_COLUMNS, type WatchlistColumnId } from '@/lib/terminal/watchlist-columns';

// Chooses which plan columns the watchlist shows. Saved per user, so it follows you across browsers.
export default function WatchlistColumnPicker({ columns }: { columns: WatchlistColumnId[] }) {
    const router = useRouter();
    const [selected, setSelected] = useState(new Set<string>(columns));
    const [saving, setSaving] = useState(false);

    const toggle = async (id: WatchlistColumnId) => {
        const next = new Set(selected);
        if (next.has(id)) next.delete(id); else next.add(id);
        setSelected(next);
        setSaving(true);
        const res = await saveWatchlistColumns([...next]);
        setSaving(false);
        if (!res.ok) { toast.error(res.error); setSelected(selected); return; }
        router.refresh();
    };

    return (
        <Popover>
            <PopoverTrigger asChild>
                <button type="button" className="btn btn-ghost"><Columns3 /> Columns</button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-60 border-line bg-card p-2">
                <p className="kicker px-2 pb-1.5 pt-1">Watchlist columns{saving && ' · saving…'}</p>
                {WATCHLIST_COLUMNS.map((c) => (
                    <label key={c.id} className="flex cursor-pointer items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-[13px] text-foreground hover:bg-hover">
                        <input type="checkbox" className="accent-[var(--brand)]" checked={selected.has(c.id)} onChange={() => void toggle(c.id)} />
                        {c.label}
                    </label>
                ))}
            </PopoverContent>
        </Popover>
    );
}
