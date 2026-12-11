// Redaction for server logs and error text. Brokerage account ids are masked to prefix + last two characters
// (DU…67); credential-shaped strings and database passwords are removed. Pure, safe in any runtime.

const ACCOUNT = /\b((?:DU|DF)[A-Z]?|U)(\d{5,8})\b/g;
const RULES: [RegExp, string][] = [
    [/\b(sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{16,}/g, '$1[redacted]'],
    [/\b(AIza)[0-9A-Za-z_-]{30,}/g, '$1[redacted]'],
    [/\b((?:ghp|gho|github_pat)_)[A-Za-z0-9_]{20,}/g, '$1[redacted]'],
    [/\b((?:mongodb(?:\+srv)?|postgres(?:ql)?|redis):\/\/[^\s:/@]+:)[^\s@]+@/g, '$1[redacted]@'],
    [/\b(token|password|passwd|secret|api[_-]?key)(\s*[=:]\s*)[^\s,;&]+/gi, '$1$2[redacted]'],
];

export function maskAccount(id: string): string {
    const m = /^((?:DU|DF)[A-Z]?|U)(\d{5,8})$/.exec(id.trim());
    return m ? `${m[1]}…${m[2].slice(-2)}` : 'account';
}

export function redact(text: string): string {
    let out = text.replace(ACCOUNT, (_m, p: string, d: string) => `${p}…${d.slice(-2)}`);
    for (const [re, to] of RULES) out = out.replace(re, to);
    return out;
}

function redactArg(a: unknown): unknown {
    if (typeof a === 'string') return redact(a);
    if (a instanceof Error) {
        const e = new Error(redact(a.message));
        e.name = a.name;
        e.stack = a.stack ? redact(a.stack) : undefined;
        return e;
    }
    if (a && typeof a === 'object') {
        try {
            return JSON.parse(redact(JSON.stringify(a)));
        } catch {
            return '[unserialisable object]';
        }
    }
    return a;
}

// Wraps console.log/info/warn/error/debug once per process so every server log line is redacted, including logs
// from libraries.
export function installConsoleRedaction(c: Console = console): void {
    const flag = Symbol.for('mwt.consoleRedaction');
    const holder = c as unknown as Record<symbol, boolean>;
    if (holder[flag]) return;
    holder[flag] = true;
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        const orig = c[level].bind(c);
        c[level] = (...args: unknown[]) => orig(...args.map(redactArg));
    }
}
