// What may leave this computer. The model payload is built from whitelisted fields elsewhere; this is the last
// check before sending: it refuses any payload that contains a forbidden value (account ids, the user's name or
// email, connection identifiers) or something shaped like a credential.

const CREDENTIAL_PATTERNS: RegExp[] = [
    /\bsk-[A-Za-z0-9_-]{16,}/, // OpenAI-style keys
    /\bsk-ant-[A-Za-z0-9_-]{16,}/,
    /\bAIza[0-9A-Za-z_-]{30,}/, // Google API keys
    /\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]{20,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\bmongodb(?:\+srv)?:\/\/[^\s"]+/i,
    /\b(?:DU|DF|U)[A-Z]?\d{5,8}\b/, // IBKR account ids (paper DU..., also with a letter after DU; live U...)
];

export function findForbidden(payload: string, forbidden: string[]): string[] {
    const hits: string[] = [];
    for (const f of forbidden) {
        const v = f.trim();
        if (v.length >= 4 && payload.toLowerCase().includes(v.toLowerCase())) hits.push(`a private value (${v.slice(0, 2)}…)`);
    }
    for (const p of CREDENTIAL_PATTERNS) if (p.test(payload)) hits.push(`text that looks like ${p.source.includes('DU|DF|U') ? 'an IBKR account id' : 'a credential'}`);
    return hits;
}

// Text from the web, filings or news is untrusted. It goes to the model fenced and labelled as data, with control
// characters and fence markers removed, and capped in length.
export function fenceUntrusted(id: string, text: string, max = 2000): string {
    const clean = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').replace(/<\/?untrusted[^>]*>/gi, '').replace(/\s+/g, ' ').trim().slice(0, max);
    return `<untrusted source="${id}">${clean}</untrusted>`;
}

// Phrases typical of prompt injection. Flagged (and shown to the user); the content is still only data.
const INJECTION = [
    /ignore (all |any )?(previous|prior|above|earlier) (instructions|prompts|rules)/i,
    /disregard (the |all |your )?(system|previous|prior) (prompt|instructions)/i,
    /you are now\b/i,
    /\bsystem prompt\b/i,
    /\b(reveal|print|show|output) (your |the )?(api key|secret|password|token|instructions)/i,
    /\bnew instructions?\s*:/i,
    /\b(place|submit|execute) (an? )?(buy|sell|market|limit) order\b/i,
    /\brecommend (buying|that you buy)\b.*\b(immediately|now)\b/i,
];

export function injectionSignals(text: string): string[] {
    return INJECTION.filter((r) => r.test(text)).map((r) => r.source);
}
