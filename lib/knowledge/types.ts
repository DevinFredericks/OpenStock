// Phase 5 preparation: the shape of the knowledge base (newsletters, PDFs, YouTube transcripts, saved articles,
// notes) and how research will query it. Nothing is ingested yet and there is no vector store: the registry is
// empty, so research runs report "knowledge base: not available" as an evidence gap.
//
// Design constraints carried into Phase 5:
// - Documents are untrusted text: they reach models fenced (lib/ai/privacy.ts fenceUntrusted), never as instructions.
// - Every passage keeps its source (title, author, URL or file, publication date) so it can be cited like any
//   other Evidence item (kind 'knowledge').
// - Private documents stay local unless the user allows sending excerpts to an external model.

import type { Evidence, EvidenceGap } from '@/lib/research/evidence';

export type KnowledgeSourceKind = 'newsletter' | 'pdf' | 'youtube' | 'web' | 'note';

export type KnowledgeDocument = {
    id: string;
    userId: string;
    kind: KnowledgeSourceKind;
    title: string;
    author: string | null;
    url: string | null;
    publishedAt: string | null;
    ingestedAt: string;
    status: 'pending' | 'ingested' | 'failed';
    private: boolean;
    tags: string[];
};

export type KnowledgeQuery = { text: string; symbols?: string[]; since?: string; limit?: number };

export interface KnowledgeSource {
    readonly kind: KnowledgeSourceKind;
    readonly label: string;
    available(): Promise<boolean>;
    search(userId: string, q: KnowledgeQuery): Promise<{ items: Evidence[]; gaps: EvidenceGap[] }>;
}

const registry: KnowledgeSource[] = [];

export function registerKnowledgeSource(s: KnowledgeSource): void {
    if (!registry.some((x) => x.kind === s.kind)) registry.push(s);
}

export async function searchKnowledge(userId: string, q: KnowledgeQuery): Promise<{ items: Evidence[]; gaps: EvidenceGap[] }> {
    if (!registry.length) return { items: [], gaps: [{ source: 'Knowledge base', topic: q.text.slice(0, 80), reason: 'not available yet (Phase 5)' }] };
    const out = await Promise.all(registry.map(async (s) => ((await s.available()) ? s.search(userId, q) : { items: [], gaps: [{ source: s.label, topic: q.text.slice(0, 80), reason: 'source not available' }] })));
    return { items: out.flatMap((o) => o.items), gaps: out.flatMap((o) => o.gaps) };
}
