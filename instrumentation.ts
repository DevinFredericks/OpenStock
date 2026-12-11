// Next.js calls register() once when the server process starts.
// 1. Server logs are redacted (brokerage account ids masked, credential-like strings removed) in every runtime.
// 2. The analysis and research scheduler runs in the Node.js server only (not on the Edge runtime or Cloudflare
//    Workers, which have no long-lived process), and can be turned off with MWT_SCHEDULER=off.
export async function register() {
    const { installConsoleRedaction } = await import('@/lib/redact');
    installConsoleRedaction();
    if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.MWT_SCHEDULER === 'off') return;
    if (typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers') return; // no long-lived process
    const { startScheduler } = await import('@/lib/analysis/scheduler.server');
    startScheduler();
}
