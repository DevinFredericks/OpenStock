'use client';

import { Fragment, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { LocalTime } from '@/components/terminal/DataStatus';
import { SCREEN_IDS, SCREEN_LABELS, type ScreenId } from '@/lib/analysis/screens';
import { TREND_LABELS, type TrendLabel } from '@/lib/analysis/evaluate';
import type { ScreenRow } from '@/lib/analysis/run.server';
import { percent, price } from '@/lib/terminal/format';
import { cn } from '@/lib/utils';

const TREND_TONE: Partial<Record<TrendLabel, string>> = { strong_uptrend: 'text-up', uptrend: 'text-up', downtrend: 'text-down', strong_downtrend: 'text-down', insufficient_data: 'text-faint' };
const num = (v: number | null | undefined, d = 2) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—');

type Filters = { scope: string; type: string; profile: string; sector: string; currency: string; signal: string; rankedOnly: boolean };

export default function ScreenerTable({ rows, lists, profiles }: { rows: ScreenRow[]; lists: { id: string; name: string }[]; profiles: { id: string; name: string }[] }) {
    const [f, setF] = useState<Filters>({ scope: 'all', type: 'all', profile: 'all', sector: 'all', currency: 'all', signal: 'all', rankedOnly: false });
    const [open, setOpen] = useState<Set<string>>(new Set());
    const values = (get: (r: ScreenRow) => string | null) => [...new Set(rows.map(get).filter((x): x is string => !!x))].sort();
    const types = values((r) => r.assetType);
    const sectors = values((r) => r.sector);
    const currencies = values((r) => r.currency);

    const shown = useMemo(() => rows.filter((r) => {
        if (f.scope === 'holdings' && !r.holding) return false;
        if (f.scope === 'plans' && !r.plan) return false;
        if (f.scope !== 'all' && f.scope !== 'holdings' && f.scope !== 'plans' && !r.watchlists.includes(f.scope)) return false;
        if (f.type !== 'all' && r.assetType !== f.type) return false;
        if (f.profile !== 'all' && (f.profile === 'none' ? r.profile : r.profile?.id !== f.profile)) return false;
        if (f.sector !== 'all' && (r.sector ?? '') !== f.sector) return false;
        if (f.currency !== 'all' && r.currency !== f.currency) return false;
        if (f.signal !== 'all' && !r.screens?.hits.some((h) => h.id === f.signal)) return false;
        if (f.rankedOnly && !r.screens?.rankable) return false;
        return true;
    }), [rows, f]);

    const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
    const select = (key: keyof Filters, label: string, options: [string, string][]) => (
        <label className="tm-field min-w-[130px]">
            <span className="form-label">{label}</span>
            <select className="tm-input" value={String(f[key])} onChange={(e) => setF({ ...f, [key]: e.target.value })} aria-label={label}>
                <option value="all">All</option>
                {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
        </label>
    );

    return (
        <div>
            <div className="flex flex-wrap items-end gap-3 p-4 pb-2" role="group" aria-label="Screener filters">
                {select('scope', 'Universe', [['holdings', 'Holdings'], ['plans', 'Plans'], ['starred', 'Watchlist'], ...lists.map((l) => [l.id, `List · ${l.name}`] as [string, string])])}
                {select('type', 'Type', types.map((t) => [t, t]))}
                {select('profile', 'Strategy', [['none', 'No profile'], ...profiles.map((p) => [p.id, p.name] as [string, string])])}
                {select('sector', 'Sector', sectors.map((s) => [s, s]))}
                {select('currency', 'Currency', currencies.map((c) => [c, c]))}
                {select('signal', 'Signal', SCREEN_IDS.map((id) => [id, SCREEN_LABELS[id]]))}
                <label className="flex h-9 items-center gap-2 text-[13px] text-muted-foreground">
                    <input type="checkbox" checked={f.rankedOnly} onChange={(e) => setF({ ...f, rankedOnly: e.target.checked })} /> Ranked only
                </label>
                <span className="ml-auto text-[12px] text-faint">{shown.length} of {rows.length}</span>
            </div>
            <div className="overflow-x-auto">
                <table className="data-table" data-testid="screener-table">
                    <thead>
                        <tr>
                            <th aria-label="Details" />
                            <th>Instrument</th>
                            <th className="is-num">Score</th>
                            <th>Signals</th>
                            <th className="is-num">Price</th>
                            <th>Trend</th>
                            <th className="is-num">To entry</th>
                            <th className="is-num">R:R</th>
                            <th>Data</th>
                        </tr>
                    </thead>
                    <tbody>
                        {shown.map((r) => {
                            const e = r.evaluation;
                            const s = r.screens;
                            const isOpen = open.has(r.key);
                            const href = r.history.provider === 'yahoo' && r.history.providerSymbol ? `/stocks/${encodeURIComponent(r.history.providerSymbol)}` : null;
                            const name = <><span className="mono font-semibold text-foreground">{r.symbol}</span> <span className="text-[11px] text-faint">{[r.exchange, r.currency].filter(Boolean).join(' · ')}</span></>;
                            return (
                                <Fragment key={r.key}>
                                    <tr className="cursor-pointer" onClick={() => toggle(r.key)} data-testid={`screen-row-${r.symbol}`}>
                                        <td className="w-6 text-faint">{isOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}</td>
                                        <td>
                                            {href ? <Link href={href} className="hover:text-brand-ink" onClick={(ev) => ev.stopPropagation()}>{name}</Link> : name}
                                            <span className="block text-[11px] text-faint">{r.sources.join(' · ')}{r.profile ? ` · ${r.profile.name}` : ''}</span>
                                        </td>
                                        <td className="is-num">
                                            {s?.rankable ? <span className="font-semibold text-foreground">{s.score}</span> : <span className="text-[11.5px] text-faint" title={s?.notRankedReason ?? r.error ?? ''}>Not ranked</span>}
                                        </td>
                                        <td>
                                            <div className="flex max-w-[340px] flex-wrap gap-1">
                                                {s?.hits.map((h) => <span key={h.id} className={cn('pill h-6 px-2 text-[11px]', h.id === 'holding_risk' ? 'text-warn' : 'is-brand')} title={h.detail}>{SCREEN_LABELS[h.id as ScreenId]}</span>)}
                                                {s && !s.hits.length && <span className="text-[12px] text-faint">None</span>}
                                                {s && !s.profileFit.ok && <span className="pill h-6 px-2 text-[11px] text-warn" title={s.profileFit.reasons.join('; ')}>Outside profile</span>}
                                                {!s && <span className="text-[12px] text-down" title={r.error ?? ''}>{r.error ? 'No data' : '—'}</span>}
                                            </div>
                                        </td>
                                        <td className="is-num">
                                            <span className="font-semibold text-foreground">{price(e?.price.value)}</span>
                                            <span className="block text-[11px] text-faint">{e?.price.date ?? ''}{e?.price.intraday ? ' · intraday' : ''}</span>
                                        </td>
                                        <td className={cn('text-[12.5px]', e && TREND_TONE[e.trend.label])}>{e ? TREND_LABELS[e.trend.label] : '—'}</td>
                                        <td className={cn('is-num', e?.plan.inEntryRange && 'text-up font-semibold')}>{e?.plan.distanceToEntry === 0 ? 'In range' : percent(e?.plan.distanceToEntry ?? null, { signed: true })}</td>
                                        <td className="is-num">{typeof e?.plan.plannedRewardRisk === 'number' ? `${e.plan.plannedRewardRisk.toFixed(1)}R` : '—'}</td>
                                        <td className="text-[11.5px]">
                                            <span className={cn(r.history.status === 'fresh' ? 'text-faint' : r.history.status === 'stale' ? 'text-warn' : 'text-down')}>{r.history.status}</span>
                                            <span className="block text-faint">{r.history.provider ?? '—'}{r.history.lastBarDate ? ` · ${r.history.lastBarDate}` : ''}{r.history.demo ? ' · DEMO' : ''}</span>
                                        </td>
                                    </tr>
                                    {isOpen && (
                                        <tr className="bg-muted/30">
                                            <td />
                                            <td colSpan={8} className="py-3"><RowDetail r={r} /></td>
                                        </tr>
                                    )}
                                </Fragment>
                            );
                        })}
                    </tbody>
                </table>
                {!shown.length && <p className="p-6 text-center text-[13px] text-faint">Nothing matches these filters.</p>}
            </div>
        </div>
    );
}

function RowDetail({ r }: { r: ScreenRow }) {
    const e = r.evaluation;
    const s = r.screens;
    const kv = (k: string, v: string) => <div className="flex justify-between gap-3"><span className="text-faint">{k}</span><span className="num text-foreground">{v}</span></div>;
    return (
        <div className="grid gap-4 text-[12.5px] md:grid-cols-3">
            <div className="space-y-2">
                <h4 className="kicker">Why it appears</h4>
                {s?.hits.length ? s.hits.map((h) => <p key={h.id}><span className="font-semibold text-foreground">{SCREEN_LABELS[h.id as ScreenId]}</span> <span className="text-faint">({Math.round(h.strength * 100)}% strength)</span><br />{h.detail}</p>) : <p className="text-faint">No screener triggered.</p>}
                {s && !s.rankable && <p className="text-warn">Not ranked: {s.notRankedReason}</p>}
                {s && !s.profileFit.ok && <p className="text-warn">Profile: {s.profileFit.reasons.join('; ')}</p>}
                {!!s?.notEvaluated.length && (
                    <div><span className="text-faint">Could not evaluate:</span>
                        <ul className="list-disc pl-4 text-faint">{s.notEvaluated.map((n) => <li key={n.id}>{SCREEN_LABELS[n.id as ScreenId]}: {n.reason}</li>)}</ul>
                    </div>
                )}
                {r.error && <p className="text-down">{r.error}</p>}
            </div>
            <div className="space-y-1">
                <h4 className="kicker">Indicators (completed sessions)</h4>
                {e ? <>
                    {kv('SMA 20 / 50 / 200', `${price(e.sma[20])} / ${price(e.sma[50])} / ${price(e.sma[200])}`)}
                    {kv('RSI 14', num(e.rsi14, 1))}
                    {kv('MACD / signal / hist', `${num(e.macd.macd)} / ${num(e.macd.signal)} / ${num(e.macd.histogram)}`)}
                    {kv('ATR 14', `${price(e.atr14)} (${percent(e.atrPct)})`)}
                    {kv('Volatility 20d / 60d', `${percent(e.volatility.hv20, { digits: 0 })} / ${percent(e.volatility.hv60, { digits: 0 })}`)}
                    {kv('Relative volume', e.relativeVolume20 === null ? '—' : `${e.relativeVolume20.toFixed(2)}x`)}
                    {kv('52-week high / low', `${price(e.range52w.high)} / ${price(e.range52w.low)}${e.range52w.complete ? '' : ' (partial)'}`)}
                    {kv('From 52-week high', percent(e.range52w.fromHigh, { signed: true }))}
                    {kv(`vs ${r.benchmark} 3 / 6 / 12 m`, e.relativeStrength ? `${percent(e.relativeStrength.r63, { signed: true })} / ${percent(e.relativeStrength.r126, { signed: true })} / ${percent(e.relativeStrength.r252, { signed: true })}` : '—')}
                    {kv('Support', e.levels.supports.map((l) => price(l.price)).join(', ') || '—')}
                    {kv('Resistance', e.levels.resistances.map((l) => price(l.price)).join(', ') || '—')}
                </> : <p className="text-faint">No evaluation.</p>}
            </div>
            <div className="space-y-1">
                <h4 className="kicker">Plan and position</h4>
                {r.plan ? <>
                    {kv('Planned entry', r.plan.entryLow !== null && r.plan.entryHigh !== null && r.plan.entryLow !== r.plan.entryHigh ? `${price(r.plan.entryLow)}–${price(r.plan.entryHigh)}` : price(r.plan.entryLow ?? r.plan.entryHigh))}
                    {kv('Planned stop / target', `${price(r.plan.stop)} / ${price(r.plan.target)}`)}
                    {kv('Plan status', r.plan.status)}
                </> : <p className="text-faint">No plan.</p>}
                {r.holding && <>
                    {kv('Held', `${r.holding.quantity} @ ${price(r.holding.avgCost)} · ${r.holding.accountName}`)}
                    {kv('Broker stops', r.holding.brokerStops.length ? r.holding.brokerStops.map((x) => price(x)).join(', ') : 'None')}
                </>}
                {e && <>
                    {kv('To planned stop', percent(e.plan.distanceToPlannedStop, { signed: true }))}
                    {kv('To broker stop', percent(e.plan.distanceToBrokerStop, { signed: true }))}
                    {kv('R:R from latest price', typeof e.plan.rewardRiskFromPrice === 'number' ? `${e.plan.rewardRiskFromPrice.toFixed(2)}R` : '—')}
                </>}
                <h4 className="kicker pt-2">Source</h4>
                <p className="text-faint">
                    {r.history.provider ?? 'none'}{r.history.providerSymbol ? ` · ${r.history.providerSymbol}` : ''} · {r.history.adjustment === 'split' ? 'split-adjusted, not dividend-adjusted' : r.history.adjustment ?? '—'}
                    {' · '}last bar {r.history.lastBarDate ?? '—'} · fetched <LocalTime iso={r.history.fetchedAt} />{r.history.demo ? ' · DEMO DATA' : ''}
                </p>
                {!!e?.insufficient.length && <p className="text-faint">Insufficient data: {e.insufficient.map((i) => `${i.field} (${i.reason})`).join('; ')}</p>}
                {!!e?.warnings.length && <p className="text-warn">{e.warnings.join(' ')}</p>}
            </div>
        </div>
    );
}
