import { timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { importForLinkedUsers } from '@/lib/ibkr/sync.server';

// Called by the local IBKR service after each successful sync. It carries no data: the app authenticates the
// caller with the shared service token, then pulls the snapshot from the service itself.
export const dynamic = 'force-dynamic';

function authorized(req: NextRequest): boolean {
    const token = process.env.IBKR_SERVICE_TOKEN || '';
    if (token.length < 32) return false;
    const got = Buffer.from(req.headers.get('authorization') ?? '');
    const want = Buffer.from(`Bearer ${token}`);
    return got.length === want.length && timingSafeEqual(got, want);
}

export async function POST(req: NextRequest) {
    if (!authorized(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    const result = await importForLinkedUsers();
    return NextResponse.json({ ok: result.ok, users: result.users, ...(result.error ? { error: result.error } : {}) }, { status: result.ok ? 200 : 502 });
}
