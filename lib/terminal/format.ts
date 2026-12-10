// Display formatting for the terminal. Null means unknown and is shown as an em dash, never as 0.

export function money(value: number | null | undefined, currency: string, opts: { signed?: boolean; compact?: boolean } = {}): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    try {
        const s = new Intl.NumberFormat('en-US', {
            style: 'currency',
            currency,
            notation: opts.compact && Math.abs(value) >= 100_000 ? 'compact' : 'standard',
            maximumFractionDigits: Math.abs(value) < 1 && value !== 0 ? 4 : 2,
        }).format(value);
        return opts.signed && value > 0 ? `+${s}` : s;
    } catch {
        return `${value.toFixed(2)} ${currency}`;
    }
}

export function price(value: number | null | undefined, currency?: string): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    const digits = Math.abs(value) < 1 ? 4 : 2;
    const n = value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    return currency ? `${n} ${currency}` : n;
}

export function percent(fraction: number | null | undefined, opts: { signed?: boolean; digits?: number } = {}): string {
    if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return '—';
    const v = fraction * 100;
    const s = `${v.toFixed(opts.digits ?? 1)}%`;
    return opts.signed && v > 0 ? `+${s}` : s;
}

export function quantity(value: number | null | undefined): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return value.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

export const toneOf = (value: number | null | undefined) =>
    typeof value !== 'number' || value === 0 ? 'text-muted-foreground' : value > 0 ? 'text-up' : 'text-down';
