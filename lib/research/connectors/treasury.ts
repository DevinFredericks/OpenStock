// US Treasury Fiscal Data: the Treasury General Account (TGA) closing balance from the Daily Treasury Statement.
// Free, no key. A falling TGA adds reserves to the banking system; a rising one drains them.

import { cached } from '@/lib/research/cache.server';
import { getJson, type Http } from '@/lib/research/http';
import { makeEvidence, type EvidenceSet } from '@/lib/research/evidence';
import type { Observation } from '@/lib/research/connectors/fred';

type Row = { record_date: string; account_type: string; open_today_bal: string; close_today_bal: string };

// The DTS has reported the closing balance in either column over the years; take the first numeric one.
export function parseTga(rows: Row[]): Observation[] {
    const out: Observation[] = [];
    for (const r of rows) {
        if (!/Closing Balance/i.test(r.account_type) || !/TGA|Treasury General Account/i.test(r.account_type)) continue;
        const v = [r.close_today_bal, r.open_today_bal].map(Number).find((x) => Number.isFinite(x) && x > 0);
        if (v !== undefined) out.push({ d: r.record_date, v });
    }
    return out.sort((a, b) => a.d.localeCompare(b.d));
}

export async function tgaBalance(o: { http?: Http; now?: Date; force?: boolean } = {}): Promise<EvidenceSet & { series: Observation[] | null }> {
    const now = o.now ?? new Date();
    const url = 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance?sort=-record_date&page%5Bsize%5D=400&fields=record_date,account_type,open_today_bal,close_today_bal&filter=account_type:in:(Treasury%20General%20Account%20(TGA)%20Closing%20Balance)';
    const r = await cached(`treasury:tga:${now.toISOString().slice(0, 10)}`, 6 * 3_600_000, async () => parseTga((await getJson<{ data: Row[] }>('US Treasury', url, { http: o.http })).data ?? []), { force: o.force });
    if (!r.ok || !r.data.length) return { items: [], gaps: [{ source: 'US Treasury Fiscal Data', topic: 'Treasury General Account balance', reason: r.ok ? 'no rows' : r.error }], series: null };
    const obs = r.data;
    const last = obs[obs.length - 1];
    const back = (days: number) => { const d = new Date(Date.parse(last.d) - days * 86_400_000).toISOString().slice(0, 10); return [...obs].reverse().find((x) => x.d <= d) ?? null; };
    const m1 = back(30);
    return {
        series: obs,
        gaps: [],
        items: [makeEvidence({ key: `tga:${last.d}`, kind: 'macro', title: 'Treasury General Account closing balance', publisher: 'US Treasury, Daily Treasury Statement', url: 'https://fiscaldata.treasury.gov/datasets/daily-treasury-statement/operating-cash-balance', publishedAt: null, eventDate: last.d, retrievedAt: r.retrievedAt.toISOString(), cache: r.state, structured: true, data: { unit: 'USD millions', latest: last.v, latestDate: last.d, change1m: m1 ? last.v - m1.v : null }, excerpt: null })],
    };
}
