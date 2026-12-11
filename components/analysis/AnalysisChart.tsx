'use client';

import { useEffect, useRef } from 'react';
import type { ChartLine, ChartMarker } from '@/lib/analysis/stock.server';

// Candles, SMA 20/50/200 and the user's levels. Planned levels are dashed; real broker orders and holdings are
// solid, so a plan is never mistaken for an order. Fills are markers on their trade date.
const COLORS: Record<ChartLine['kind'], string> = {
    planned_entry: '#60a5fa', planned_stop: '#f87171', planned_target: '#4ade80',
    avg_cost: '#e5e7eb', broker_stop: '#ef4444', broker_buy: '#3b82f6', broker_sell: '#22c55e', attached_exit: '#a78bfa',
};
const SMA_COLORS = { 20: '#facc15', 50: '#fb923c', 200: '#c084fc' } as const;

export default function AnalysisChart({ bars, smas, lines, markers, height = 420 }: {
    bars: { time: string; open: number; high: number; low: number; close: number }[];
    smas: { n: 20 | 50 | 200; points: { time: string; value: number }[] }[];
    lines: ChartLine[]; markers: ChartMarker[]; height?: number;
}) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = ref.current;
        if (!el || !bars.length) return;
        let disposed = false;
        let cleanup = () => {};
        void import('lightweight-charts').then(({ createChart, CandlestickSeries, LineSeries, LineStyle, createSeriesMarkers }) => {
            if (disposed) return;
            const chart = createChart(el, {
                height, autoSize: true,
                layout: { background: { color: 'transparent' }, textColor: '#9ca3af', attributionLogo: true },
                grid: { vertLines: { color: 'rgba(148,163,184,0.08)' }, horzLines: { color: 'rgba(148,163,184,0.08)' } },
                rightPriceScale: { borderVisible: false }, timeScale: { borderVisible: false },
            });
            const candles = chart.addSeries(CandlestickSeries, { upColor: '#22c55e', downColor: '#ef4444', borderVisible: false, wickUpColor: '#22c55e', wickDownColor: '#ef4444' });
            candles.setData(bars);
            for (const s of smas) {
                const line = chart.addSeries(LineSeries, { color: SMA_COLORS[s.n], lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, title: `SMA ${s.n}` });
                line.setData(s.points);
            }
            for (const l of lines) {
                candles.createPriceLine({ price: l.price, color: COLORS[l.kind], lineWidth: l.actual ? 2 : 1, lineStyle: l.actual ? LineStyle.Solid : LineStyle.Dashed, axisLabelVisible: true, title: l.label });
            }
            if (markers.length) {
                const first = bars[0].time;
                createSeriesMarkers(candles, markers.filter((m) => m.time >= first).map((m) => ({
                    time: m.time, position: m.side === 'buy' ? 'belowBar' : 'aboveBar', color: m.side === 'buy' ? '#3b82f6' : '#f59e0b', shape: m.side === 'buy' ? 'arrowUp' : 'arrowDown', text: m.text,
                })));
            }
            chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - 260), to: bars.length + 5 });
            cleanup = () => chart.remove();
        });
        return () => { disposed = true; cleanup(); };
    }, [bars, smas, lines, markers, height]);

    return (
        <div>
            <div ref={ref} style={{ height }} data-testid="analysis-chart" />
            <ul className="flex flex-wrap gap-x-4 gap-y-1 px-1 pt-2 text-[11.5px] text-faint">
                <li><span className="me-1 inline-block w-4 border-t-2 border-dashed border-current align-middle" />Planned level (yours, not an order)</li>
                <li><span className="me-1 inline-block w-4 border-t-2 border-solid border-current align-middle" />Broker order or holding</li>
                {smas.map((s) => <li key={s.n}><span className="me-1 inline-block w-4 border-t-2 align-middle" style={{ borderColor: SMA_COLORS[s.n] }} />SMA {s.n}</li>)}
                <li>▲▼ fills (P = paper)</li>
            </ul>
        </div>
    );
}
