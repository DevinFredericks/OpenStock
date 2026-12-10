"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Bell, Search, Star } from "lucide-react";
import { useTranslations } from "next-intl";
import CreateAlertModal from "./CreateAlertModal";
import AddToListMenu from "./AddToListMenu";
import WatchlistButton from "@/components/WatchlistButton";
import ChangePill from "@/components/ChangePill";
import PriceFlash from "@/components/PriceFlash";
import { useLiveQuotes } from "@/hooks/useLiveQuotes";
import { SearchButton } from "@/components/SearchCommand";
import { formatNumber, formatPrice } from "@/lib/utils";
import { hasFinnhubQuotes } from "@/lib/markets";
import type { getWatchlistData } from "@/lib/actions/finnhub.actions";
import { distanceToEntry, plannedEntry, rewardToRisk } from "@/lib/terminal/calc";
import { PLAN_STATUS_LABELS, TIMEFRAME_LABELS, type PlanStatus, type Timeframe } from "@/lib/terminal/types";
import { percent, price as fmtPrice } from "@/lib/terminal/format";
import type { WatchlistColumnId, WatchlistPlan } from "@/lib/terminal/watchlist-columns";
import { LocalTime } from "@/components/terminal/DataStatus";

type Row = Awaited<ReturnType<typeof getWatchlistData>>[number];
const SUGGESTIONS = ['AAPL', 'NVDA', 'MSFT', 'TSLA', 'AMZN'];

// Plan columns (terminal): rendered after the market columns. `columns` undefined keeps the original table.
const PLAN_COLUMNS: { id: WatchlistColumnId; label: string }[] = [
    { id: 'entry', label: 'Planned entry' },
    { id: 'distanceToEntry', label: 'To entry' },
    { id: 'stop', label: 'Planned stop' },
    { id: 'target', label: 'Target' },
    { id: 'rewardRisk', label: 'R:R' },
    { id: 'timeframe', label: 'Timeframe' },
    { id: 'thesis', label: 'Thesis' },
    { id: 'status', label: 'Status' },
    { id: 'lastAnalysis', label: 'Last analysis' },
];

function planCell(id: WatchlistColumnId, plan: WatchlistPlan | undefined, price: number) {
    if (!plan) return <span className="text-faint">—</span>;
    switch (id) {
        case 'entry':
            return plan.entryLow !== null && plan.entryHigh !== null && plan.entryLow !== plan.entryHigh
                ? `${fmtPrice(plan.entryLow)}–${fmtPrice(plan.entryHigh)}`
                : fmtPrice(plan.entryLow ?? plan.entryHigh);
        case 'distanceToEntry': {
            const d = distanceToEntry(price || null, plan.entryLow, plan.entryHigh);
            return d === 0 ? <span className="text-up">In range</span> : percent(d === null ? null : -d, { signed: true });
        }
        case 'stop': return fmtPrice(plan.stopLoss);
        case 'target': return fmtPrice(plan.target);
        case 'rewardRisk': {
            const rr = rewardToRisk(plannedEntry(plan.entryLow, plan.entryHigh), plan.stopLoss, plan.target);
            return rr === null ? '—' : `${rr.toFixed(1)}R`;
        }
        case 'timeframe': return plan.timeframe ? TIMEFRAME_LABELS[plan.timeframe as Timeframe] ?? plan.timeframe : '—';
        case 'thesis': return plan.thesis ? <span className="block max-w-64 truncate whitespace-nowrap text-[12.5px]" title={plan.thesis}>{plan.thesis}</span> : '—';
        case 'status': return <span className="pill h-6 px-2">{PLAN_STATUS_LABELS[plan.status as PlanStatus] ?? plan.status}</span>;
        case 'lastAnalysis': return <LocalTime iso={plan.lastAnalysisAt} fallback="Never" />;
        default: return null;
    }
}

export default function WatchlistTable({ initialRows, lists = [], plans = {}, columns }: { initialRows: Row[]; lists?: { id: string; name: string }[]; plans?: Record<string, WatchlistPlan>; columns?: WatchlistColumnId[] }) {
    const shown = new Set(columns ?? ['price', 'changePercent']);
    const planColumns = columns ? PLAN_COLUMNS.filter((c) => shown.has(c.id)) : [];
    const t = useTranslations('WatchlistTableRow');
    const th = useTranslations('WatchlistTable.headers');
    const [baseRows, setBaseRows] = useState(initialRows);
    const live = useLiveQuotes(baseRows.map((r) => r.symbol));

    // Server re-renders (after add/remove) replace the local copy
    useEffect(() => setBaseRows(initialRows), [initialRows]);

    const rows = baseRows.map((r) => {
        const q = live[r.symbol];
        return q?.c ? { ...r, price: q.c, change: q.d ?? r.change, changePercent: q.dp ?? r.changePercent } : r;
    });

    if (rows.length === 0) {
        return (
            <div className="empty-state">
                <span className="empty-icon"><Star className="size-5" /></span>
                <h3>{t('emptyTitle')}</h3>
                <p className="max-w-sm">{t('emptyBody')}</p>
                <SearchButton className="btn btn-primary mt-3"><Search /> {t('searchStocks')}</SearchButton>
                <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                    {SUGGESTIONS.map((s) => (
                        <Link key={s} href={`/stocks/${s}`} className="pill mono h-7 px-3 hover:bg-hover hover:text-foreground">{s}</Link>
                    ))}
                </div>
            </div>
        );
    }

    return (
        // Columns drop by the card's width, not the viewport's, so the table fits wherever it sits.
        // In a phone-width card the layout is fixed: the name truncates and the % pill sits under the price.
        <div className="@container overflow-x-auto rounded-[14px]">
            <table className="data-table @max-[560px]:table-fixed @max-[560px]:[&_td]:px-2 @max-[560px]:[&_th]:px-2">
                <thead>
                    <tr>
                        <th className="@max-[560px]:truncate">{th('company')}</th>
                        {shown.has('price') && <th className="is-num @max-[560px]:w-[112px]">{th('price')}</th>}
                        {shown.has('changePercent') && <th className="is-num @max-[560px]:hidden">{t('today')}</th>}
                        <th className="is-num @max-[740px]:hidden">{th('change')}</th>
                        <th className="is-num @max-[660px]:hidden">{th('marketCap')}</th>
                        {planColumns.map((c) => <th key={c.id} className={c.id === 'thesis' || c.id === 'status' || c.id === 'timeframe' || c.id === 'lastAnalysis' ? '' : 'is-num'}>{c.label}</th>)}
                        <th className="w-[88px] @max-[560px]:w-[120px]"><span className="sr-only">{th('action')}</span></th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={row.symbol}>
                            <td className="max-w-[320px]">
                                <Link href={`/stocks/${row.symbol}`} className="group flex items-center gap-3">
                                    {row.logo ? (
                                        <span className="logo-well @max-[560px]:hidden"><img src={row.logo} alt="" className="size-full object-contain p-1" /></span>
                                    ) : (
                                        <span className="logo-well is-empty @max-[560px]:hidden">{row.symbol[0]}</span>
                                    )}
                                    <span className="min-w-0">
                                        <span dir="auto" className="block max-w-40 truncate font-semibold rtl:text-right @min-[900px]:max-w-56 text-foreground group-hover:text-brand-ink transition-colors" title={row.name}>{row.name}</span>
                                        <span className="mono block truncate text-[12px] text-faint">{row.symbol}</span>
                                    </span>
                                </Link>
                            </td>
                            {shown.has('price') && <td className="is-num font-semibold text-foreground">
                                <PriceFlash value={row.price} className="px-1">{row.price ? formatPrice(row.price, row.currency) : '—'}</PriceFlash>
                                <div className="mt-1 @min-[560px]:hidden"><ChangePill value={row.price ? row.changePercent : null} /></div>
                            </td>}
                            {shown.has('changePercent') && <td className="is-num @max-[560px]:hidden"><ChangePill value={row.price ? row.changePercent : null} /></td>}
                            <td className="is-num text-muted-foreground @max-[740px]:hidden">{row.price ? `${row.change > 0 ? '+' : ''}${row.change.toFixed(2)}` : '—'}</td>
                            <td className="is-num text-muted-foreground @max-[660px]:hidden">{row.marketCap ? formatNumber(row.marketCap) : '—'}</td>
                            {planColumns.map((c) => (
                                <td key={c.id} className={c.id === 'thesis' || c.id === 'status' || c.id === 'timeframe' || c.id === 'lastAnalysis' ? 'text-muted-foreground' : 'is-num'}>
                                    {planCell(c.id, plans[row.symbol], row.price)}
                                </td>
                            ))}
                            <td>
                                <div className="flex items-center justify-end gap-1">
                                    <AddToListMenu symbol={row.symbol} company={row.name} lists={lists} />
                                    {hasFinnhubQuotes(row.symbol) ? (
                                        <CreateAlertModal symbol={row.symbol} currentPrice={row.price} currency={row.currency}>
                                            <button type="button" className="icon-btn" title={t('setAlertLabel', { symbol: row.symbol })} aria-label={t('setAlertLabel', { symbol: row.symbol })}>
                                                <Bell />
                                            </button>
                                        </CreateAlertModal>
                                    ) : (
                                        <span className="icon-btn opacity-40" title={t('alertsUnavailable')}><Bell /></span>
                                    )}
                                    <WatchlistButton
                                        symbol={row.symbol}
                                        company={row.name}
                                        isInWatchlist
                                        variant="icon"
                                        onWatchlistChange={(sym, added) => {
                                            if (!added) setBaseRows((current) => current.filter((r) => r.symbol !== sym));
                                        }}
                                    />
                                </div>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
