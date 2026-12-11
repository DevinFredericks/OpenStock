// Input parsing shared by server actions. Throws InputError with a message fit for a form; run() turns errors into
// an ActionResult so nothing internal leaks to the browser.

import { Types } from 'mongoose';
import { CURRENCY_PATTERN } from '@/lib/terminal/types';

export type ActionResult = { ok: true; id?: string } | { ok: false; error: string };

export class InputError extends Error {}

// ---- Input parsing (throws InputError with a message fit for the form) ----

export const text = (v: unknown, field: string, max: number, required = false): string | undefined => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!s) {
        if (required) throw new InputError(`${field} is required`);
        return undefined;
    }
    if (s.length > max) throw new InputError(`${field} is too long`);
    return s;
};

export const number = (v: unknown, field: string, opts: { required?: boolean; min?: number; allowNegative?: boolean; nonZero?: boolean } = {}): number | undefined => {
    if (v === null || v === undefined || v === '') {
        if (opts.required) throw new InputError(`${field} is required`);
        return undefined;
    }
    const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
    if (!Number.isFinite(n)) throw new InputError(`${field} must be a number`);
    if (!opts.allowNegative && n < (opts.min ?? 0)) throw new InputError(`${field} must be ${opts.min ?? 0} or more`);
    if (opts.nonZero && n === 0) throw new InputError(`${field} cannot be zero`);
    return n;
};

export const date = (v: unknown, field: string): Date | undefined => {
    if (v === null || v === undefined || v === '') return undefined;
    const d = new Date(String(v));
    if (Number.isNaN(d.getTime())) throw new InputError(`${field} is not a valid date`);
    return d;
};

export const oneOf = <T extends string>(v: unknown, allowed: readonly T[], field: string, fallback?: T): T => {
    if ((v === undefined || v === '') && fallback) return fallback;
    if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T;
    throw new InputError(`${field} is not valid`);
};

export const currency = (v: unknown, field = 'Currency'): string => {
    const c = String(v ?? '').trim().toUpperCase();
    if (!CURRENCY_PATTERN.test(c)) throw new InputError(`${field} must be a 3-letter code like USD`);
    return c;
};

export const objectId = (v: unknown, field: string): Types.ObjectId => {
    if (typeof v !== 'string' || !Types.ObjectId.isValid(v)) throw new InputError(`${field} is not valid`);
    return new Types.ObjectId(v);
};

export async function run(fn: () => Promise<ActionResult>): Promise<ActionResult> {
    try {
        return await fn();
    } catch (e) {
        if (e instanceof InputError) return { ok: false, error: e.message };
        if ((e as { code?: number })?.code === 11000) return { ok: false, error: 'That already exists' };
        if ((e as Error)?.name === 'ValidationError') return { ok: false, error: (e as Error).message };
        if ((e as Error)?.message === 'Unauthorized') return { ok: false, error: 'Please sign in again' };
        console.error('Action failed', e);
        return { ok: false, error: 'Something went wrong. Nothing was saved.' };
    }
}

