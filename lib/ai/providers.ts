// Server-side AI provider calls over fetch (no SDKs). Keys come from environment variables only; they are never
// stored in the database, logged, or returned to the browser. `fetchImpl` is injectable for tests.
//
// Structured output per provider:
//   openai             chat/completions with response_format json_schema (strict)
//   anthropic          messages API with one forced tool whose input_schema is the schema
//   gemini             generateContent with responseMimeType application/json
//   ollama             /api/chat with `format` = the schema
//   openai_compatible  chat/completions with response_format json_object
// The schema is also written into the prompt, and every response is validated afterwards regardless.

import { redact } from '@/lib/redact';

export const PROVIDER_IDS = ['openai', 'anthropic', 'gemini', 'ollama', 'openai_compatible', 'demo'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_LABELS: Record<ProviderId, string> = {
    openai: 'OpenAI',
    anthropic: 'Anthropic Claude',
    gemini: 'Google Gemini',
    ollama: 'Ollama (local)',
    openai_compatible: 'OpenAI-compatible endpoint',
    demo: 'Demo (deterministic, no AI)',
};

export type ProviderEnv = { apiKey: string | null; baseUrl: string };

// Environment variables, read at call time so a restart is not needed after editing .env in dev.
export function providerEnv(id: ProviderId, env: Record<string, string | undefined> = process.env): ProviderEnv {
    switch (id) {
        case 'openai': return { apiKey: env.OPENAI_API_KEY || null, baseUrl: (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '') };
        case 'anthropic': return { apiKey: env.ANTHROPIC_API_KEY || null, baseUrl: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1').replace(/\/+$/, '') };
        case 'gemini': return { apiKey: env.GEMINI_API_KEY || null, baseUrl: (env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '') };
        case 'ollama': return { apiKey: null, baseUrl: (env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '') };
        case 'openai_compatible': return { apiKey: env.OPENAI_COMPATIBLE_API_KEY || null, baseUrl: (env.OPENAI_COMPATIBLE_BASE_URL || '').replace(/\/+$/, '') };
        case 'demo': return { apiKey: null, baseUrl: '' };
    }
}

const LOCAL_HOST = /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i;

// Whether calls leave this computer. Ollama and compatible endpoints count as local only on a loopback address.
export function isExternal(id: ProviderId, env: ProviderEnv): boolean {
    if (id === 'demo') return false;
    if (id === 'ollama' || id === 'openai_compatible') return !LOCAL_HOST.test(env.baseUrl);
    return true;
}

export function isConfigured(id: ProviderId, env: ProviderEnv): { ok: true } | { ok: false; reason: string } {
    if (id === 'demo') return { ok: true };
    if (id === 'ollama') return { ok: true };
    if (id === 'openai_compatible') return env.baseUrl ? { ok: true } : { ok: false, reason: 'OPENAI_COMPATIBLE_BASE_URL is not set in .env' };
    const name = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY' }[id];
    return env.apiKey ? { ok: true } : { ok: false, reason: `${name} is not set in .env` };
}

export type ErrorKind = 'not_configured' | 'auth' | 'rate_limited' | 'unavailable' | 'bad_request' | 'timeout' | 'bad_response';

export class ProviderError extends Error {
    constructor(public kind: ErrorKind, message: string, public status: number | null = null, public retryAfterMs: number | null = null) {
        super(message);
        this.name = 'ProviderError';
    }
    get retryable() { return this.kind === 'rate_limited' || this.kind === 'unavailable' || this.kind === 'timeout'; }
}

export type ProviderRequest = {
    model: string;
    system: string;
    user: string;
    schema: Record<string, unknown> | null;
    schemaName: string;
    maxOutputTokens: number;
    temperature: number | null; // null = provider default (some reasoning models reject a temperature)
    timeoutMs: number;
};

export type ProviderResponse = { text: string; inputTokens: number | null; outputTokens: number | null; model: string; finishReason: string | null };

type Fetch = typeof fetch;

// Errors never include response bodies verbatim beyond a short, key-free excerpt.
async function errorFrom(res: Response, provider: string): Promise<ProviderError> {
    let detail = '';
    try { detail = (await res.text()).replace(/\s+/g, ' ').slice(0, 300); } catch { /* ignore */ }
    detail = redact(detail.replace(/(sk-|AIza|key=)[\w-]{6,}/g, '$1***'));
    const ra = Number(res.headers.get('retry-after'));
    const retryAfterMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : null;
    const msg = `${provider} returned HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
    if (res.status === 401 || res.status === 403) return new ProviderError('auth', msg, res.status);
    if (res.status === 429) return new ProviderError('rate_limited', msg, res.status, retryAfterMs);
    if (res.status >= 500 || res.status === 529) return new ProviderError('unavailable', msg, res.status, retryAfterMs);
    return new ProviderError('bad_request', msg, res.status);
}

async function post(fetchImpl: Fetch, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, provider: string): Promise<unknown> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
        if (!res.ok) throw await errorFrom(res, provider);
        try { return await res.json(); } catch { throw new ProviderError('bad_response', `${provider} returned a body that is not JSON`); }
    } catch (e) {
        if (e instanceof ProviderError) throw e;
        if ((e as Error).name === 'AbortError') throw new ProviderError('timeout', `${provider} did not answer within ${Math.round(timeoutMs / 1000)} s`);
        throw new ProviderError('unavailable', `${provider} could not be reached: ${(e as Error).message}`);
    } finally {
        clearTimeout(timer);
    }
}

async function get(fetchImpl: Fetch, url: string, headers: Record<string, string>, timeoutMs: number, provider: string): Promise<unknown> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, { headers, signal: ctrl.signal });
        if (!res.ok) throw await errorFrom(res, provider);
        return await res.json();
    } catch (e) {
        if (e instanceof ProviderError) throw e;
        if ((e as Error).name === 'AbortError') throw new ProviderError('timeout', `${provider} did not answer within ${Math.round(timeoutMs / 1000)} s`);
        throw new ProviderError('unavailable', `${provider} could not be reached: ${(e as Error).message}`);
    } finally {
        clearTimeout(timer);
    }
}

const schemaHint = (r: ProviderRequest) => (r.schema ? `\n\nRespond with one JSON object only, matching this JSON Schema exactly:\n${JSON.stringify(r.schema)}` : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

type R = Record<string, unknown>;

export async function callProvider(id: ProviderId, env: ProviderEnv, r: ProviderRequest, fetchImpl: Fetch = fetch): Promise<ProviderResponse> {
    const conf = isConfigured(id, env);
    if (!conf.ok) throw new ProviderError('not_configured', conf.reason);
    if (!r.model) throw new ProviderError('not_configured', 'No model selected for this task (AI settings)');
    const label = PROVIDER_LABELS[id];
    switch (id) {
        case 'openai':
        case 'openai_compatible': {
            const strict = id === 'openai' && r.schema;
            const body: R = {
                model: r.model,
                messages: [{ role: 'system', content: r.system }, { role: 'user', content: r.user + (strict ? '' : schemaHint(r)) }],
                ...(strict ? { response_format: { type: 'json_schema', json_schema: { name: r.schemaName, strict: true, schema: r.schema } } } : r.schema ? { response_format: { type: 'json_object' } } : {}),
                ...(id === 'openai' ? { max_completion_tokens: r.maxOutputTokens } : { max_tokens: r.maxOutputTokens }),
                ...(r.temperature !== null ? { temperature: r.temperature } : {}),
            };
            const j = (await post(fetchImpl, `${env.baseUrl}/chat/completions`, env.apiKey ? { Authorization: `Bearer ${env.apiKey}` } : {}, body, r.timeoutMs, label)) as R;
            const choice = ((j.choices as R[] | undefined) ?? [])[0] as R | undefined;
            const msg = choice?.message as R | undefined;
            if (msg?.refusal) throw new ProviderError('bad_response', `${label} refused: ${String(msg.refusal).slice(0, 200)}`);
            const text = typeof msg?.content === 'string' ? msg.content : '';
            if (!text) throw new ProviderError('bad_response', `${label} returned an empty message`);
            const u = (j.usage ?? {}) as R;
            return { text, inputTokens: num(u.prompt_tokens), outputTokens: num(u.completion_tokens), model: String(j.model ?? r.model), finishReason: (choice?.finish_reason as string) ?? null };
        }
        case 'anthropic': {
            const tool = r.schema ? { name: r.schemaName, description: 'Return the result in this exact structure.', input_schema: r.schema } : null;
            const body: R = {
                model: r.model,
                max_tokens: r.maxOutputTokens,
                system: r.system,
                messages: [{ role: 'user', content: r.user }],
                ...(tool ? { tools: [tool], tool_choice: { type: 'tool', name: tool.name } } : {}),
                ...(r.temperature !== null ? { temperature: r.temperature } : {}),
            };
            const j = (await post(fetchImpl, `${env.baseUrl}/messages`, { 'x-api-key': env.apiKey!, 'anthropic-version': '2023-06-01' }, body, r.timeoutMs, label)) as R;
            const blocks = (j.content as R[] | undefined) ?? [];
            const toolUse = blocks.find((b) => b.type === 'tool_use');
            const text = toolUse ? JSON.stringify(toolUse.input) : blocks.filter((b) => b.type === 'text').map((b) => String(b.text)).join('');
            if (!text) throw new ProviderError('bad_response', `${label} returned no content`);
            const u = (j.usage ?? {}) as R;
            return { text, inputTokens: num(u.input_tokens), outputTokens: num(u.output_tokens), model: String(j.model ?? r.model), finishReason: (j.stop_reason as string) ?? null };
        }
        case 'gemini': {
            const model = r.model.replace(/^models\//, '');
            const body: R = {
                systemInstruction: { parts: [{ text: r.system }] },
                contents: [{ role: 'user', parts: [{ text: r.user + schemaHint(r) }] }],
                generationConfig: { maxOutputTokens: r.maxOutputTokens, ...(r.schema ? { responseMimeType: 'application/json' } : {}), ...(r.temperature !== null ? { temperature: r.temperature } : {}) },
            };
            const j = (await post(fetchImpl, `${env.baseUrl}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': env.apiKey! }, body, r.timeoutMs, label)) as R;
            const cand = ((j.candidates as R[] | undefined) ?? [])[0] as R | undefined;
            const parts = ((cand?.content as R | undefined)?.parts as R[] | undefined) ?? [];
            const text = parts.map((p) => String(p.text ?? '')).join('');
            if (!text) throw new ProviderError('bad_response', `${label} returned no content${cand?.finishReason ? ` (${String(cand.finishReason)})` : ''}`);
            const u = (j.usageMetadata ?? {}) as R;
            return { text, inputTokens: num(u.promptTokenCount), outputTokens: num(u.candidatesTokenCount), model: String(j.modelVersion ?? model), finishReason: (cand?.finishReason as string) ?? null };
        }
        case 'ollama': {
            const body: R = {
                model: r.model,
                stream: false,
                messages: [{ role: 'system', content: r.system }, { role: 'user', content: r.user + schemaHint(r) }],
                ...(r.schema ? { format: r.schema } : {}),
                options: { num_predict: r.maxOutputTokens, ...(r.temperature !== null ? { temperature: r.temperature } : {}) },
            };
            const j = (await post(fetchImpl, `${env.baseUrl}/api/chat`, {}, body, r.timeoutMs, label)) as R;
            const text = String(((j.message as R | undefined)?.content) ?? '');
            if (!text) throw new ProviderError('bad_response', `${label} returned an empty message`);
            return { text, inputTokens: num(j.prompt_eval_count), outputTokens: num(j.eval_count), model: String(j.model ?? r.model), finishReason: (j.done_reason as string) ?? null };
        }
        case 'demo':
            throw new ProviderError('bad_request', 'The demo provider is handled by the client, not called over the network');
    }
}

// The provider's own list of models, so model ids are never assumed. Used by the connection test.
export async function listModels(id: ProviderId, env: ProviderEnv, fetchImpl: Fetch = fetch, timeoutMs = 15_000): Promise<string[]> {
    const conf = isConfigured(id, env);
    if (!conf.ok) throw new ProviderError('not_configured', conf.reason);
    const label = PROVIDER_LABELS[id];
    switch (id) {
        case 'openai':
        case 'openai_compatible': {
            const j = (await get(fetchImpl, `${env.baseUrl}/models`, env.apiKey ? { Authorization: `Bearer ${env.apiKey}` } : {}, timeoutMs, label)) as R;
            return ((j.data as R[] | undefined) ?? []).map((m) => String(m.id)).sort();
        }
        case 'anthropic': {
            const j = (await get(fetchImpl, `${env.baseUrl}/models?limit=100`, { 'x-api-key': env.apiKey!, 'anthropic-version': '2023-06-01' }, timeoutMs, label)) as R;
            return ((j.data as R[] | undefined) ?? []).map((m) => String(m.id));
        }
        case 'gemini': {
            const j = (await get(fetchImpl, `${env.baseUrl}/models?pageSize=200`, { 'x-goog-api-key': env.apiKey! }, timeoutMs, label)) as R;
            return ((j.models as R[] | undefined) ?? [])
                .filter((m) => ((m.supportedGenerationMethods as string[] | undefined) ?? []).includes('generateContent'))
                .map((m) => String(m.name).replace(/^models\//, ''));
        }
        case 'ollama': {
            const j = (await get(fetchImpl, `${env.baseUrl}/api/tags`, {}, timeoutMs, label)) as R;
            return ((j.models as R[] | undefined) ?? []).map((m) => String(m.name));
        }
        case 'demo':
            return ['demo-deterministic'];
    }
}
