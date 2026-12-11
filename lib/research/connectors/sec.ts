// SEC EDGAR: filings and XBRL fundamentals for US-listed companies. Free, no key; fair-access rules ask for a
// User-Agent and fewer than 10 requests per second (https://www.sec.gov/os/accessing-edgar-data).
// The User-Agent is SEC_USER_AGENT from .env; the default is generic and carries no personal details.

import { US_TICKERS } from '@/lib/seo/tickers';
import { cached } from '@/lib/research/cache.server';
import { getJson, type Http } from '@/lib/research/http';
import { makeEvidence, type EvidenceSet } from '@/lib/research/evidence';
import { computeFundamentals, type Fundamentals } from '@/lib/research/fundamentals';

const UA = () => process.env.SEC_USER_AGENT?.trim() || 'MarketWizardsTerminal/1.0 (self-hosted research client)';
const headers = () => ({ 'User-Agent': UA(), Accept: 'application/json' });
const DAY = 86_400_000;
const pad = (cik: string | number) => String(cik).padStart(10, '0');
const PUBLISHER = 'SEC EDGAR';

export type Filing = { form: string; filed: string; reportDate: string | null; accession: string; url: string; description: string };
const IMPORTANT_FORMS = new Set(['10-K', '10-Q', '8-K', '20-F', '6-K', '40-F', '10-K/A', '10-Q/A', 'S-1', 'DEF 14A', '424B4', 'SC 13D', 'SC 13G']);

export async function cikFor(symbol: string, o: { http?: Http } = {}): Promise<{ cik: string } | { reason: string }> {
    const sym = symbol.toUpperCase().replace(/\.US$/, '');
    const local = US_TICKERS.find((t) => t.symbol === sym || t.symbol === sym.replace('-', '.'));
    if (local?.cik) return { cik: pad(local.cik) };
    if (!process.env.SEC_USER_AGENT) return { reason: `${sym} is not in the bundled S&P 500 / Nasdaq-100 list; set SEC_USER_AGENT (an app name and contact email of your choosing) to look up other US companies at sec.gov` };
    const r = await cached('sec:company_tickers', 7 * DAY, () => getJson<Record<string, { cik_str: number; ticker: string }>>('SEC', 'https://www.sec.gov/files/company_tickers.json', { http: o.http, headers: headers() }));
    if (!r.ok) return { reason: r.error };
    const hit = Object.values(r.data).find((t) => t.ticker === sym || t.ticker === sym.replace('.', '-'));
    return hit ? { cik: pad(hit.cik_str) } : { reason: `${sym} has no SEC filings under that ticker (non-US or not an SEC registrant)` };
}

type Submissions = { name: string; filings: { recent: { form: string[]; filingDate: string[]; reportDate: string[]; accessionNumber: string[]; primaryDocument: string[]; primaryDocDescription: string[] } } };

export function parseFilings(cik: string, s: Submissions, limit = 15): Filing[] {
    const r = s.filings.recent;
    const out: Filing[] = [];
    for (let i = 0; i < r.form.length && out.length < limit; i++) {
        if (!IMPORTANT_FORMS.has(r.form[i])) continue;
        const acc = r.accessionNumber[i];
        out.push({ form: r.form[i], filed: r.filingDate[i], reportDate: r.reportDate[i] || null, accession: acc, url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, '')}/${r.primaryDocument[i]}`, description: r.primaryDocDescription[i] || r.form[i] });
    }
    return out;
}

export async function secEvidence(symbol: string, o: { http?: Http; force?: boolean } = {}): Promise<EvidenceSet & { fundamentals: Fundamentals | null }> {
    const set: EvidenceSet & { fundamentals: Fundamentals | null } = { items: [], gaps: [], fundamentals: null };
    const c = await cikFor(symbol, o);
    if ('reason' in c) { set.gaps.push({ source: PUBLISHER, topic: `${symbol} filings and fundamentals`, reason: c.reason }); return set; }
    const cik = c.cik;

    const subs = await cached(`sec:filings:${cik}`, 6 * 3_600_000, async () => parseFilings(cik, await getJson<Submissions>('SEC', `https://data.sec.gov/submissions/CIK${cik}.json`, { http: o.http, headers: headers() })), { force: o.force });
    if (subs.ok) {
        for (const f of subs.data.slice(0, 10)) {
            set.items.push(makeEvidence({ key: f.accession, kind: 'filing', title: `${symbol} ${f.form}: ${f.description}`, publisher: PUBLISHER, url: f.url, publishedAt: f.filed, eventDate: f.reportDate, retrievedAt: subs.retrievedAt.toISOString(), cache: subs.state, structured: true, data: { form: f.form, filed: f.filed, reportDate: f.reportDate, accession: f.accession }, excerpt: null }));
        }
    } else set.gaps.push({ source: PUBLISHER, topic: `${symbol} recent filings`, reason: subs.error });

    // The raw company facts are several MB; only the computed, sourced fundamentals are cached.
    const facts = await cached(`sec:fundamentals:${cik}`, DAY, async () => computeFundamentals(await getJson('SEC', `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { http: o.http, headers: headers(), timeoutMs: 45_000 })), { force: o.force, staleOkMs: 30 * DAY });
    if (facts.ok) {
        const f = facts.data;
        set.fundamentals = f;
        set.items.push(makeEvidence({
            key: `fundamentals:${cik}:${f.latestFiling?.accession ?? ''}`, kind: 'fundamentals', title: `${f.entityName}: reported financials (XBRL)`, publisher: PUBLISHER,
            url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=10-&dateb=&owner=include&count=40`,
            publishedAt: f.latestFiling?.filed ?? null, eventDate: f.annual[0]?.periodEnd ?? null, retrievedAt: facts.retrievedAt.toISOString(), cache: facts.state, structured: true,
            data: f as unknown as Record<string, unknown>, excerpt: null,
        }));
        for (const g of f.gaps) set.gaps.push({ source: PUBLISHER, topic: `${symbol} fundamentals`, reason: g });
    } else set.gaps.push({ source: PUBLISHER, topic: `${symbol} fundamentals`, reason: facts.error });
    return set;
}
