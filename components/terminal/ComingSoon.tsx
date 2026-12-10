import type { LucideIcon } from 'lucide-react';
import Panel from '@/components/Panel';

// Honest placeholder for a section that a later phase builds. Lists what it will do.
export default function ComingSoon({ title, sub, phase, icon: Icon, items }: { title: string; sub: string; phase: string; icon: LucideIcon; items: string[] }) {
    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">{title}</h1>
                    <p className="page-sub">{sub}</p>
                </div>
            </header>
            <Panel>
                <div className="empty-state py-14">
                    <span className="empty-icon"><Icon className="size-5" /></span>
                    <h3>Arrives in {phase}</h3>
                    <p className="max-w-md text-[13px]">Nothing here yet, and no sample data is shown. When this phase is built, this page will:</p>
                    <ul className="mt-3 flex max-w-md flex-col gap-1.5 text-left text-[13px] text-muted-foreground">
                        {items.map((item) => <li key={item} className="flex gap-2"><span className="text-brand-ink">•</span>{item}</li>)}
                    </ul>
                </div>
            </Panel>
        </>
    );
}
