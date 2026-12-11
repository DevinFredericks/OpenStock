import { LocalTime } from '@/components/terminal/DataStatus';
import type { OrderRow } from '@/lib/ibkr/view.server';
import { percent, price, quantity } from '@/lib/terminal/format';
import { cn } from '@/lib/utils';

const ROLE: Record<OrderRow['role'], { label: string; tone: string }> = {
    entry: { label: 'Entry', tone: 'is-up' },
    attached_exit: { label: 'Attached exit · waits for entry', tone: '' },
    exit_stop: { label: 'Protective stop', tone: '' },
    exit_limit: { label: 'Take profit', tone: '' },
    exit_other: { label: 'Exit', tone: '' },
    cover: { label: 'Cover', tone: '' },
    unknown: { label: 'Other', tone: '' },
};

const origin = (clientId: number | null) => (clientId === 0 ? 'TWS / mobile / web' : clientId === null ? 'Unknown' : `API client ${clientId}`);

// Actual working orders at IBKR (never planned levels). Read-only: this app cannot place, change or cancel orders.
export default function OrdersTable({ orders, compact = false }: { orders: OrderRow[]; compact?: boolean }) {
    if (orders.length === 0) return <p className="p-4 text-[13px] text-faint">No working orders at IBKR.</p>;
    return (
        <div className="overflow-x-auto rounded-[14px]">
            <table className="data-table">
                <thead>
                    <tr>
                        <th>Instrument</th>
                        <th>Order</th>
                        <th className="is-num">Qty (filled / total)</th>
                        <th className="is-num">Stop / limit</th>
                        <th className="is-num">From price</th>
                        {!compact && <th>Duration</th>}
                        <th>Status</th>
                        {!compact && <th>Placed from</th>}
                    </tr>
                </thead>
                <tbody>
                    {orders.map((o) => {
                        // A trailing order's auxPrice is the trail amount, not a price: only its computed stop is a trigger
                        const trigger = o.orderType.toUpperCase().startsWith('TRAIL') ? o.trailStopPrice : o.auxPrice;
                        return (
                            <tr key={o.id}>
                                <td><span className="mono font-semibold text-foreground">{o.symbol}</span><span className="block text-[11px] text-faint">{o.accountId} · {o.currency}</span></td>
                                <td>
                                    <span className="text-foreground">{o.action} {o.orderType}</span>
                                    <span className="mt-0.5 flex flex-wrap gap-1">
                                        <span className={cn('pill h-5 px-1.5 text-[10.5px]', ROLE[o.role].tone)}>{ROLE[o.role].label}</span>
                                        {o.hasConditions && <span className="pill h-5 bg-warn/15 px-1.5 text-[10.5px] text-warn" title={o.conditions ?? ''}>Conditional</span>}
                                        {o.ocaGroup && <span className="pill h-5 px-1.5 text-[10.5px]" title={`One-cancels-all group ${o.ocaGroup}`}>OCA</span>}
                                        {o.parentId ? <span className="pill h-5 px-1.5 text-[10.5px]" title={`Child of order ${o.parentId}`}>Bracket</span> : null}
                                    </span>
                                </td>
                                <td className="is-num">
                                    {quantity(o.filled ?? 0)} / {quantity(o.totalQuantity)}
                                    {o.filled !== null && o.filled > 0 && o.remaining !== null && o.remaining > 0 && <span className="block text-[11px] text-warn">Partially filled · {quantity(o.remaining)} left</span>}
                                </td>
                                <td className="is-num">
                                    {trigger !== null && <span className="block">Stop {price(trigger, o.currency)}{o.trailStopPrice !== null && o.orderType.startsWith('TRAIL') && <span className="text-[11px] text-faint"> (trail{o.trailingPercent !== null ? ` ${o.trailingPercent}%` : o.auxPrice !== null ? ` ${o.auxPrice}` : ''})</span>}</span>}
                                    {o.lmtPrice !== null && <span className="block">Limit {price(o.lmtPrice, o.currency)}</span>}
                                    {trigger === null && o.lmtPrice === null && <span className="text-faint">Market</span>}
                                </td>
                                <td className="is-num">{percent(o.distance, { signed: true })}</td>
                                {!compact && <td>{o.tif ?? '—'}{o.goodTillDate && <span className="block text-[11px] text-faint">until {o.goodTillDate}</span>}</td>}
                                <td>
                                    {o.status}
                                    {o.whyHeld && <span className="block text-[11px] text-warn">Held: {o.whyHeld}</span>}
                                    <span className="block text-[11px] text-faint">seen <LocalTime iso={o.lastSeenAt} /></span>
                                </td>
                                {!compact && <td className="text-[12px]">{origin(o.clientId)}</td>}
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
