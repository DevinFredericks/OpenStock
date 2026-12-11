// A small schema DSL for structured model output. One definition both validates a parsed response and emits the
// JSON Schema sent to providers that support structured output (OpenAI strict mode, Gemini responseSchema, Ollama
// format). Validation is strict: unknown keys are errors, strings are length-capped, enums are closed.

export type Issue = { path: string; message: string };
export type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

export interface Schema<T> {
    readonly kind: string;
    parse(v: unknown, path?: string): Result<T>;
    json(): Record<string, unknown>; // JSON Schema (strict-mode compatible)
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

const fail = <T>(path: string, message: string): Result<T> => ({ ok: false, issues: [{ path: path || '(root)', message }] });

export function string(o: { max?: number; min?: number; pattern?: RegExp; description?: string } = {}): Schema<string> {
    const max = o.max ?? 4000;
    return {
        kind: 'string',
        parse(v, path = '') {
            if (typeof v !== 'string') return fail(path, 'expected a string');
            if (v.length > max) return fail(path, `longer than ${max} characters`);
            if (o.min !== undefined && v.trim().length < o.min) return fail(path, `shorter than ${o.min} characters`);
            if (o.pattern && !o.pattern.test(v)) return fail(path, 'has an invalid format');
            return { ok: true, value: v };
        },
        json: () => ({ type: 'string', ...(o.description ? { description: o.description } : {}) }),
    };
}

export function number(o: { min?: number; max?: number; integer?: boolean; description?: string } = {}): Schema<number> {
    return {
        kind: 'number',
        parse(v, path = '') {
            if (typeof v !== 'number' || !Number.isFinite(v)) return fail(path, 'expected a finite number');
            if (o.integer && !Number.isInteger(v)) return fail(path, 'expected an integer');
            if (o.min !== undefined && v < o.min) return fail(path, `below ${o.min}`);
            if (o.max !== undefined && v > o.max) return fail(path, `above ${o.max}`);
            return { ok: true, value: v };
        },
        json: () => ({ type: o.integer ? 'integer' : 'number', ...(o.description ? { description: o.description } : {}) }),
    };
}

export function boolean(): Schema<boolean> {
    return {
        kind: 'boolean',
        parse: (v, path = '') => (typeof v === 'boolean' ? { ok: true, value: v } : fail(path, 'expected true or false')),
        json: () => ({ type: 'boolean' }),
    };
}

export function enumOf<const T extends readonly string[]>(values: T, description?: string): Schema<T[number]> {
    return {
        kind: 'enum',
        parse: (v, path = '') => (typeof v === 'string' && (values as readonly string[]).includes(v) ? { ok: true, value: v as T[number] } : fail(path, `must be one of ${values.join(', ')}`)),
        json: () => ({ type: 'string', enum: [...values], ...(description ? { description } : {}) }),
    };
}

export function nullable<T>(inner: Schema<T>): Schema<T | null> {
    return {
        kind: 'nullable',
        parse: (v, path = '') => (v === null ? { ok: true, value: null } : inner.parse(v, path)),
        json() {
            const j = inner.json();
            if (typeof j.type === 'string') return { ...j, type: [j.type, 'null'], ...(j.enum ? { enum: [...(j.enum as unknown[]), null] } : {}) };
            return { anyOf: [j, { type: 'null' }] };
        },
    };
}

export function array<T>(item: Schema<T>, o: { max?: number; min?: number } = {}): Schema<T[]> {
    const max = o.max ?? 50;
    return {
        kind: 'array',
        parse(v, path = '') {
            if (!Array.isArray(v)) return fail(path, 'expected an array');
            if (v.length > max) return fail(path, `more than ${max} items`);
            if (o.min !== undefined && v.length < o.min) return fail(path, `fewer than ${o.min} items`);
            const out: T[] = [];
            const issues: Issue[] = [];
            v.forEach((x, i) => { const r = item.parse(x, `${path}[${i}]`); if (r.ok) out.push(r.value); else issues.push(...r.issues); });
            return issues.length ? { ok: false, issues } : { ok: true, value: out };
        },
        json: () => ({ type: 'array', items: item.json() }),
    };
}

type Shape = Record<string, Schema<unknown>>;
export type ObjectOf<S extends Shape> = { [K in keyof S]: Infer<S[K]> };

export function object<S extends Shape>(shape: S, description?: string): Schema<ObjectOf<S>> {
    return {
        kind: 'object',
        parse(v, path = '') {
            if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(path, 'expected an object');
            const rec = v as Record<string, unknown>;
            const issues: Issue[] = [];
            for (const k of Object.keys(rec)) if (!(k in shape)) issues.push({ path: `${path}.${k}`, message: 'unexpected field' });
            const out: Record<string, unknown> = {};
            for (const [k, s] of Object.entries(shape)) {
                if (!(k in rec)) { issues.push({ path: `${path}.${k}`, message: 'missing' }); continue; }
                const r = s.parse(rec[k], `${path}.${k}`);
                if (r.ok) out[k] = r.value; else issues.push(...r.issues);
            }
            return issues.length ? { ok: false, issues } : { ok: true, value: out as ObjectOf<S> };
        },
        // Strict mode: every property required (optional ones are nullable instead), no extra properties
        json: () => ({
            type: 'object',
            properties: Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.json()])),
            required: Object.keys(shape),
            additionalProperties: false,
            ...(description ? { description } : {}),
        }),
    };
}

// Parses model text into JSON: accepts a bare object or one fenced in ```json ... ```; nothing else is guessed.
export function parseJsonText(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
    const t = text.trim();
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
    const body = fenced ? fenced[1] : t;
    try {
        return { ok: true, value: JSON.parse(body) };
    } catch {
        return { ok: false, error: 'response is not valid JSON' };
    }
}

export const formatIssues = (issues: Issue[], max = 8) => issues.slice(0, max).map((i) => `${i.path}: ${i.message}`).join('; ') + (issues.length > max ? ` (+${issues.length - max} more)` : '');
