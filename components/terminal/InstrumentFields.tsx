'use client';

import { ASSET_TYPES, ASSET_TYPE_LABELS, COMMON_CURRENCIES } from '@/lib/terminal/types';
import type { InstrumentInput } from '@/lib/actions/terminal.actions';

export const emptyInstrument = (): InstrumentInput => ({ assetType: 'stock', symbol: '', exchange: '', currency: '', name: '', dataSymbol: '', isin: '', multiplier: '1' });

// The fields that identify an instrument. Exchange and currency are required, so a ticker alone never is one.
export default function InstrumentFields({ value, onChange, locked = false }: { value: InstrumentInput; onChange: (v: InstrumentInput) => void; locked?: boolean }) {
    const set = (patch: Partial<InstrumentInput>) => onChange({ ...value, ...patch });
    return (
        <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="form-label mb-2">Instrument</legend>
            <label className="tm-field">
                <span className="form-label">Asset type</span>
                <select className="tm-input" value={value.assetType} disabled={locked} onChange={(e) => set({ assetType: e.target.value })}>
                    {ASSET_TYPES.map((t) => <option key={t} value={t}>{ASSET_TYPE_LABELS[t]}</option>)}
                </select>
            </label>
            <label className="tm-field">
                <span className="form-label">Symbol</span>
                <input className="tm-input mono uppercase" required disabled={locked} placeholder="AAPL" value={value.symbol} onChange={(e) => set({ symbol: e.target.value })} />
            </label>
            <label className="tm-field">
                <span className="form-label">Exchange</span>
                <input className="tm-input mono uppercase" required disabled={locked} placeholder="NASDAQ, XETRA, LSE" value={value.exchange} onChange={(e) => set({ exchange: e.target.value })} />
            </label>
            <label className="tm-field">
                <span className="form-label">Currency</span>
                <input className="tm-input mono uppercase" required disabled={locked} list="tm-currencies" maxLength={3} placeholder="USD" value={value.currency} onChange={(e) => set({ currency: e.target.value })} />
                <datalist id="tm-currencies">{COMMON_CURRENCIES.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
            <label className="tm-field sm:col-span-2">
                <span className="form-label">Name</span>
                <input className="tm-input" placeholder="Apple Inc." value={value.name ?? ''} onChange={(e) => set({ name: e.target.value })} />
            </label>
            <label className="tm-field">
                <span className="form-label">Quote symbol</span>
                <input className="tm-input mono uppercase" placeholder="Same as symbol, or SAP.DE" value={value.dataSymbol ?? ''} onChange={(e) => set({ dataSymbol: e.target.value })} />
                <span className="tm-hint">The Finnhub/Yahoo symbol used for prices. Leave empty if no feed covers it.</span>
            </label>
            <label className="tm-field">
                <span className="form-label">ISIN (optional)</span>
                <input className="tm-input mono uppercase" maxLength={12} placeholder="US0378331005" value={value.isin ?? ''} onChange={(e) => set({ isin: e.target.value })} />
            </label>
            <label className="tm-field">
                <span className="form-label">Multiplier</span>
                <input className="tm-input num" type="number" step="any" min="0" value={String(value.multiplier ?? '1')} onChange={(e) => set({ multiplier: e.target.value })} />
                <span className="tm-hint">1 for shares; 100 for most US options.</span>
            </label>
        </fieldset>
    );
}
