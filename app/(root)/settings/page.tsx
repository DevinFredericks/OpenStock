import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { getSettings } from '@/lib/terminal/portfolio.server';
import { isRealtime } from '@/lib/market-data';
import Panel from '@/components/Panel';
import SettingsForm from '@/components/terminal/SettingsForm';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
    const userId = await requireUserIdForRead();
    const settings = await getSettings(userId);
    return (
        <>
            <header className="page-head">
                <div>
                    <h1 className="page-title">Settings</h1>
                    <p className="page-sub">Terminal preferences. Account details live on your profile.</p>
                </div>
                <Link href="/profile" className="btn btn-ghost">Profile &amp; password <ArrowRight /></Link>
            </header>
            <div className="flex flex-col gap-3">
                <Panel title="Portfolio" sub="Currency and attention thresholds">
                    <SettingsForm initial={settings} />
                </Panel>
                <Panel title="Data sources" sub="Read-only status. Keys stay on the server in .env.">
                    <dl className="grid gap-3 p-4 text-[13px] sm:grid-cols-2">
                        <div><dt className="kicker">Quotes</dt><dd className="mt-1 text-foreground">Finnhub ({isRealtime ? 'real-time mode, 15 s' : 'cached mode: shared hourly, shown as Delayed'}); Yahoo for Tadawul and Warsaw</dd></div>
                        <div><dt className="kicker">FX rates</dt><dd className="mt-1 text-foreground">Yahoo Finance, cached 1 hour</dd></div>
                        <div><dt className="kicker">Broker (IBKR)</dt><dd className="mt-1 text-faint">Not connected · Phase 2, read-only</dd></div>
                        <div><dt className="kicker">AI provider</dt><dd className="mt-1 text-faint">Not configured for research · Phase 3 (Gemini or Ollama)</dd></div>
                    </dl>
                </Panel>
            </div>
        </>
    );
}
