// Evidence: every fact a model may use, with where it came from and how fresh it is. Models never see data that is
// not an Evidence item, and every claim they make must cite Evidence ids. Pure; safe in client components.

export const EVIDENCE_KINDS = ['price', 'technical', 'fundamentals', 'filing', 'news', 'earnings', 'macro', 'market', 'web', 'portfolio', 'monitor', 'profile', 'estimate', 'knowledge'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

// fresh = fetched for this run; cached = reused within its time-to-live; stale = the source failed and an older copy
// past its time-to-live was used (labelled); unavailable is never an Evidence item: it is an EvidenceGap.
export type CacheState = 'fresh' | 'cached' | 'stale';

export type Evidence = {
    id: string; // short, stable, citeable: E + 6 hex
    kind: EvidenceKind;
    title: string;
    publisher: string; // the data provider or publication
    url: string | null;
    publishedAt: string | null; // when the source published it (ISO)
    eventDate: string | null; // the date the fact is about (period end, observation date, earnings date)
    retrievedAt: string; // when this terminal fetched it (ISO)
    cache: CacheState;
    structured: boolean; // true = numbers from an API (trusted as data); false = free text (untrusted, fenced)
    data: Record<string, unknown> | null;
    excerpt: string | null;
    injectionSignals?: string[];
};

export type EvidenceGap = { source: string; topic: string; reason: string };

export type EvidenceSet = { items: Evidence[]; gaps: EvidenceGap[] };

export const emptySet = (): EvidenceSet => ({ items: [], gaps: [] });

export function mergeSets(...sets: EvidenceSet[]): EvidenceSet {
    const seen = new Set<string>();
    const items: Evidence[] = [];
    for (const s of sets) for (const e of s.items) if (!seen.has(e.id)) { seen.add(e.id); items.push(e); }
    const gaps = sets.flatMap((s) => s.gaps);
    return { items, gaps: gaps.filter((g, i) => gaps.findIndex((h) => h.source === g.source && h.topic === g.topic) === i) };
}

// FNV-1a: tiny, deterministic, runtime-independent. Collisions only matter within one run and are checked.
function fnv(s: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
}

export function evidenceId(kind: EvidenceKind, key: string): string {
    return `E${fnv(`${kind}|${key}`).slice(0, 6)}`;
}

export function makeEvidence(e: Omit<Evidence, 'id'> & { key: string }): Evidence {
    const { key, ...rest } = e;
    return { id: evidenceId(e.kind, key), ...rest };
}

export const CACHE_LABEL: Record<CacheState, string> = { fresh: 'Fresh', cached: 'Cached', stale: 'Stale (source failed)' };

// Age of the underlying fact, for freshness checks
export function ageDays(e: Pick<Evidence, 'eventDate' | 'publishedAt' | 'retrievedAt'>, now: Date): number | null {
    const at = e.eventDate ?? e.publishedAt;
    if (!at) return null;
    const t = Date.parse(at);
    return Number.isFinite(t) ? (now.getTime() - t) / 86_400_000 : null;
}
