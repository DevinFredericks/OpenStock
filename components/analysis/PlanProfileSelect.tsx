'use client';

import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { assignProfileToPlan } from '@/lib/actions/analysis.actions';

export default function PlanProfileSelect({ planId, value, profiles }: { planId: string; value: string | null; profiles: { id: string; name: string }[] }) {
    const router = useRouter();
    return (
        <label className="flex items-center gap-2 text-[12.5px]">
            <span className="text-faint">Plan strategy profile</span>
            <select className="tm-input h-8 max-w-[240px]" aria-label="Plan strategy profile" value={value ?? ''} onChange={async (e) => {
                const r = await assignProfileToPlan(planId, e.target.value || null);
                if (!r.ok) return void toast.error(r.error);
                toast.success('Profile assigned');
                router.refresh();
            }}>
                <option value="">None</option>
                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
        </label>
    );
}
