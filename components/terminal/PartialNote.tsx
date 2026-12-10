import type { PortfolioView } from '@/lib/terminal/portfolio.server';

// Says exactly what a total leaves out, so a partial number is never mistaken for a complete one.
export default function PartialNote({ view }: { view: PortfolioView }) {
    const { unpriced, unconverted, unconvertedCash } = view.summary;
    const sym = (ids: string[]) => ids.map((id) => view.open.find((r) => r.id === id)?.instrument.symbol ?? '?').join(', ');
    const parts = [
        unpriced.length ? `${unpriced.length} unpriced (${sym(unpriced)})` : null,
        unconverted.length ? `${unconverted.length} without an FX rate to ${view.settings.baseCurrency} (${sym(unconverted)})` : null,
        unconvertedCash.length ? `cash in ${unconvertedCash.join(', ')} (no FX rate)` : null,
    ].filter(Boolean);
    if (parts.length === 0) return null;
    return <p className="rounded-[10px] bg-warn/10 px-3 py-2 text-[12.5px] text-warn">Totals exclude {parts.join('; ')}.</p>;
}
