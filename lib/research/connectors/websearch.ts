// Optional web search (Brave Search API or Tavily). Off unless a key is set and chosen in AI settings. Results are
// untrusted text: fenced for models, scanned for injection, and only citeable as what the page said.

import { getJson, type Http } from '@/lib/research/http';
import { cached } from '@/lib/research/cache.server';
import { makeEvidence, type EvidenceSet } from '@/lib/research/evidence';
import { injectionSignals } from '@/lib/ai/privacy';

export type WebProvider = 'brave' | 'tavily';
type Hit = { title: string; url: string; snippet: string; published: string | null };

export function webSearchConfigured(p: WebProvider): boolean {
    return p === 'brave' ? !!process.env.BRAVE_SEARCH_API_KEY : !!process.env.TAVILY_API_KEY;
}

async function search(p: WebProvider, q: string, http?: Http): Promise<Hit[]> {
    if (p === 'brave') {
        const j = await getJson<{ web?: { results?: { title: string; url: string; description: string; page_age?: string; age?: string }[] } }>('Brave Search', `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=8&freshness=pm`, { http, headers: { Accept: 'application/json', 'X-Subscription-Token': process.env.BRAVE_SEARCH_API_KEY ?? '' } });
        return (j.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.description, published: r.page_age ?? null }));
    }
    const j = await getJson<{ results?: { title: string; url: string; content: string; published_date?: string }[] }>('Tavily', 'https://api.tavily.com/search', { http, method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.TAVILY_API_KEY ?? ''}` }, body: JSON.stringify({ query: q, max_results: 8, topic: 'news', days: 30 }) });
    return (j.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.content, published: r.published_date ?? null }));
}

export async function webSearch(p: WebProvider | 'none', query: string, o: { http?: Http; force?: boolean } = {}): Promise<EvidenceSet> {
    if (p === 'none') return { items: [], gaps: [{ source: 'Web search', topic: query, reason: 'web search is off (AI settings → data sources)' }] };
    if (!webSearchConfigured(p)) return { items: [], gaps: [{ source: p === 'brave' ? 'Brave Search' : 'Tavily', topic: query, reason: `${p === 'brave' ? 'BRAVE_SEARCH_API_KEY' : 'TAVILY_API_KEY'} is not set` }] };
    const r = await cached(`web:${p}:${query.toLowerCase()}:${new Date().toISOString().slice(0, 10)}`, 6 * 3_600_000, () => search(p, query, o.http), { force: o.force });
    if (!r.ok) return { items: [], gaps: [{ source: p, topic: query, reason: r.error }] };
    return {
        gaps: [],
        items: r.data.filter((h) => /^https?:\/\//.test(h.url)).map((h) => {
            const signals = injectionSignals(`${h.title} ${h.snippet}`);
            let host = '';
            try { host = new URL(h.url).host; } catch { /* filtered above */ }
            const published = h.published && Number.isFinite(Date.parse(h.published)) ? new Date(h.published).toISOString() : null;
            return makeEvidence({ key: h.url, kind: 'web', title: h.title.slice(0, 300), publisher: host, url: h.url, publishedAt: published, eventDate: null, retrievedAt: r.retrievedAt.toISOString(), cache: r.state, structured: false, data: null, excerpt: h.snippet.slice(0, 1200), ...(signals.length ? { injectionSignals: signals } : {}) });
        }),
    };
}
