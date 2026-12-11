import Link from 'next/link';
import { LocalTime } from '@/components/terminal/DataStatus';
import type { BrokerStatus } from '@/lib/ibkr/view.server';
import { cn } from '@/lib/utils';

// One line saying where brokerage numbers come from and how old they are. Shown on every page that uses them.
export default function BrokerStatusBar({ status, className }: { status: BrokerStatus; className?: string }) {
    const s = status.service;
    if (!status.linkedAccounts.length && !s) {
        return (
            <p className={cn('flex flex-wrap items-center gap-2 text-[12.5px] text-faint', className)}>
                <span className="pill h-6 px-2">IBKR not connected</span>
                <Link href="/settings#ibkr" className="text-brand-ink">Set up Interactive Brokers (read-only)</Link>
            </p>
        );
    }
    const conn = !s
        ? { label: 'IBKR service offline', tone: 'is-down' }
        : !s.connected
            ? { label: 'TWS / Gateway not connected', tone: 'is-down' }
            : { label: 'IBKR connected · read-only', tone: 'is-up' };
    return (
        <p className={cn('flex flex-wrap items-center gap-2 text-[12.5px] text-faint', className)} data-testid="broker-status">
            <span className={cn('pill h-6 px-2', conn.tone)}>{conn.label}</span>
            {!status.linkedAccounts.length && (
                <>
                    <span className="pill h-6 bg-warn/15 px-2 text-warn">No account linked: IBKR data is not included</span>
                    <Link href="/settings#ibkr" className="text-brand-ink">Link an account</Link>
                </>
            )}
            {status.environment !== 'unknown' && <span className={cn('pill h-6 px-2', status.environment === 'live' ? 'is-down' : '')}>{status.environment === 'live' ? 'Live account' : 'Paper account'}</span>}
            {status.source === 'mock' && <span className="pill h-6 bg-warn/15 px-2 text-warn">Demo data (mock service)</span>}
            <span>
                Last successful sync: <span className="text-foreground"><LocalTime iso={status.lastSuccessAt} fallback="never" /></span>
            </span>
            {status.dataStatus === 'stale' && <span className="pill h-6 bg-warn/15 px-2 text-warn">Stale: showing the last successful sync</span>}
            {status.lastError && status.lastAttemptAt && status.lastSuccessAt && status.lastAttemptAt > status.lastSuccessAt && (
                <span className="text-warn" title={status.lastError}>Last attempt failed</span>
            )}
            <Link href="/settings#ibkr" className="text-brand-ink">IBKR settings</Link>
        </p>
    );
}
