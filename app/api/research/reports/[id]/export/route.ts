import { NextResponse } from 'next/server';
import { requireUserIdForRead } from '@/lib/better-auth/auth';
import { getReport } from '@/lib/research/views.server';
import { reportMarkdown } from '@/lib/research/render';

export const dynamic = 'force-dynamic';

// Export a research report or briefing as Markdown or JSON (the stored record with its evidence and checks).
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const userId = await requireUserIdForRead();
    const { id } = await params;
    const r = await getReport(userId, id);
    if (!r) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const format = new URL(req.url).searchParams.get('format') === 'json' ? 'json' : 'md';
    const name = `${r.kind}-${r.finishedAt.slice(0, 10)}-${r.mode}`.replace(/[^a-z0-9_-]/gi, '_');
    if (format === 'json') {
        return new NextResponse(JSON.stringify({ exportedAt: new Date().toISOString(), report: r }, null, 2), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.json"`, 'Cache-Control': 'no-store' } });
    }
    return new NextResponse(reportMarkdown(r), { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.md"`, 'Cache-Control': 'no-store' } });
}
