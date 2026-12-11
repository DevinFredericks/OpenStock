import Panel from '@/components/Panel';
import AnalysisChart from '@/components/analysis/AnalysisChart';
import { LocalTime } from '@/components/terminal/DataStatus';
import PlanProfileSelect from '@/components/analysis/PlanProfileSelect';
import { connectToDatabase } from '@/database/mongoose';
import { strategyProfileModel } from '@/database/models/strategy-profile.model';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { loadStockAnalysis } from '@/lib/analysis/stock.server';
import { SCREEN_LABELS, type ScreenId } from '@/lib/analysis/screens';
import { TREND_LABELS } from '@/lib/analysis/evaluate';
import { percent, price } from '@/lib/terminal/format';

const kv = (k: string, v: string) => <div className="flex justify-between gap-3"><span className="text-faint">{k}</span><span className="num text-foreground">{v}</span></div>;

// Deterministic technical analysis for this instrument, computed the same way as the Opportunities screener.
export default async function StockAnalysisSection({ symbol }: { symbol: string }) {
    const userId = await requireUserIdForRead();
    const [a, profiles] = await Promise.all([
        loadStockAnalysis(userId, symbol),
        connectToDatabase().then((db) => strategyProfileModel(db).find({ userId }, { name: 1 }).lean()),
    ]);
    if (!a) return null;
    const { row } = a;
    const e = row.evaluation;
    const s = row.screens;
    const source = `${row.history.provider ?? 'no provider'}${row.history.providerSymbol ? ` · ${row.history.providerSymbol}` : ''} · split-adjusted, not dividend-adjusted · last bar ${row.history.lastBarDate ?? '—'} (${row.history.status})${row.history.demo ? ' · DEMO DATA' : ''}`;
    return (
        <>
            <Panel title="Analysis chart" sub={<>Daily candles with your plan, holdings, IBKR orders and fills{a.environments.includes('paper') ? ' · includes PAPER account data' : ''}. {source}</>}>
                {a.bars.length ? <div className="p-3"><AnalysisChart bars={a.bars} smas={a.smas} lines={a.lines} markers={a.markers} /></div> : <p className="p-4 text-[13px] text-faint">No price history: {row.error ?? row.history.error ?? 'unavailable'}.</p>}
            </Panel>
            <Panel title="Technical analysis" action={row.plan && profiles.length ? <PlanProfileSelect planId={row.plan.id} value={row.plan.strategyProfileId} profiles={profiles.map((p) => ({ id: String(p._id), name: p.name }))} /> : undefined} sub={<>Rule-based, from completed daily sessions{row.profile ? ` · profile: ${row.profile.name}` : ''} · computed <LocalTime iso={e?.evaluatedAt ?? null} /></>}>
                {!e ? <p className="p-4 text-[13px] text-faint">{row.error ?? 'Not enough data to analyse.'}</p> : (
                    <div className="grid gap-4 p-4 text-[12.5px] md:grid-cols-2" data-testid="analysis-panel">
                        <div className="space-y-1">
                            {kv('Trend', TREND_LABELS[e.trend.label])}
                            <p className="text-[11.5px] text-faint">{e.trend.rule}</p>
                            {kv('Price', `${price(e.price.value)} ${a.currency ?? ''}${e.price.intraday ? ' (intraday)' : ''}`)}
                            {kv('SMA 20 / 50 / 200', `${price(e.sma[20])} / ${price(e.sma[50])} / ${price(e.sma[200])}`)}
                            {kv('RSI 14', e.rsi14 === null ? '—' : e.rsi14.toFixed(1))}
                            {kv('MACD histogram', e.macd.histogram === null ? '—' : e.macd.histogram.toFixed(3))}
                            {kv('ATR 14', `${price(e.atr14)} (${percent(e.atrPct)})`)}
                            {kv('Volatility 60d', percent(e.volatility.hv60, { digits: 0 }))}
                            {kv('From 52-week high', percent(e.range52w.fromHigh, { signed: true }))}
                            {kv(`vs ${row.benchmark} (3 months)`, percent(e.relativeStrength?.r63 ?? null, { signed: true }))}
                            {kv('Support', e.levels.supports.map((l) => price(l.price)).join(', ') || '—')}
                            {kv('Resistance', e.levels.resistances.map((l) => price(l.price)).join(', ') || '—')}
                        </div>
                        <div className="space-y-2">
                            <div>
                                <span className="kicker">Screens</span>
                                {s?.rankable ? <p className="text-foreground">Score {s.score} <span className="text-faint">(ranking heuristic, not a probability)</span></p> : <p className="text-faint">Not ranked: {s?.notRankedReason ?? row.error}</p>}
                                {s?.hits.map((h) => <p key={h.id}><span className="font-semibold text-foreground">{SCREEN_LABELS[h.id as ScreenId]}</span>: {h.detail}</p>)}
                                {s && !s.hits.length && <p className="text-faint">No screener triggered.</p>}
                                {s && !s.profileFit.ok && <p className="text-warn">{s.profileFit.reasons.join('; ')}</p>}
                            </div>
                            {(row.plan || row.holding) && (
                                <div className="space-y-1">
                                    <span className="kicker">Levels</span>
                                    {kv('To planned entry', e.plan.distanceToEntry === 0 ? 'In range' : percent(e.plan.distanceToEntry, { signed: true }))}
                                    {kv('To planned stop', percent(e.plan.distanceToPlannedStop, { signed: true }))}
                                    {kv('To broker stop', percent(e.plan.distanceToBrokerStop, { signed: true }))}
                                    {kv('Planned reward-to-risk', e.plan.plannedRewardRisk === null ? '—' : `${e.plan.plannedRewardRisk.toFixed(2)}R`)}
                                </div>
                            )}
                            {!!e.insufficient.length && <p className="text-[11.5px] text-faint">Insufficient data: {e.insufficient.map((i) => i.field).join(', ')}</p>}
                            {!!e.warnings.length && <p className="text-[11.5px] text-warn">{e.warnings.join(' ')}</p>}
                        </div>
                    </div>
                )}
            </Panel>
        </>
    );
}
