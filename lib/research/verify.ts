// Post-checks on model output. Pure.
// - Citations must name evidence from this run; unknown ids are removed and reported.
// - A "fact" must cite evidence, and every number in it must appear in the cited evidence (within rounding);
//   otherwise it is removed from the report and listed as a verification note.
// - Proposed price levels (entry, stop, targets) must be anchored: near a number in the cited evidence, a computed
//   technical level, or the verified price ± a multiple of ATR. Unanchored levels are flagged, never silently kept.

import type { Evidence } from '@/lib/research/evidence';
import type { Finding } from '@/lib/research/proposal';

type RawFinding = { statement: string; type: Finding['type']; evidenceIds: string[]; stance: Finding['stance'] };

export function checkIds(ids: string[], known: Map<string, Evidence>, where: string, flags: string[]): string[] {
    const ok: string[] = [];
    for (const id of ids) {
        if (known.has(id)) { if (!ok.includes(id)) ok.push(id); }
        else flags.push(`Removed citation ${id} in ${where}: not evidence from this run`);
    }
    return ok;
}

const UNIT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, t: 1e12, tn: 1e12, trillion: 1e12 };

// Numbers a statement asserts. Years, dates, quarter names and small counts are not checked.
export function extractNumbers(s: string): { raw: string; values: number[] }[] {
    const out: { raw: string; values: number[] }[] = [];
    const cleaned = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ').replace(/\b(?:Q[1-4]|H[12]|FY|CY)\s?'?\d{2,4}\b/gi, ' ').replace(/\b[A-Z]{1,5}\d{1,4}\b/g, ' ');
    const re = /(-|−)?\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(%|x\b|bps\b|pp\b|k\b|thousand\b|mn?\b|million\b|bn?\b|billion\b|tn?\b|trillion\b)?/gi;
    for (const m of cleaned.matchAll(re)) {
        const n = Number(`${m[2].replace(/,/g, '')}${m[3] ?? ''}`) * (m[1] ? -1 : 1);
        const unit = (m[4] ?? '').toLowerCase();
        if (!Number.isFinite(n)) continue;
        if (!unit && !m[3] && Math.abs(n) <= 12) continue; // counts: "3 months", "2 risks"
        if (!unit && !m[3] && n >= 1900 && n <= 2100) continue; // years
        const values = unit === '%' ? [n / 100, n] : unit === 'bps' ? [n / 10_000, n / 100, n] : unit === 'pp' ? [n, n / 100] : unit === 'x' ? [n] : UNIT[unit] ? [n * UNIT[unit], n] : [n];
        out.push({ raw: m[0].trim(), values });
    }
    return out;
}

export function evidenceNumbers(e: Evidence): number[] {
    const nums: number[] = [];
    const walk = (v: unknown, depth: number) => {
        if (depth > 6) return;
        if (typeof v === 'number' && Number.isFinite(v)) nums.push(v);
        else if (typeof v === 'string') { for (const x of extractNumbers(v)) nums.push(...x.values); }
        else if (Array.isArray(v)) v.slice(0, 400).forEach((x) => walk(x, depth + 1));
        else if (v && typeof v === 'object') Object.values(v).forEach((x) => walk(x, depth + 1));
    };
    walk(e.data, 0);
    walk(e.title, 0);
    walk(e.excerpt, 0);
    return nums;
}

const close = (a: number, b: number, rel: number) => Math.abs(a - b) <= Math.max(rel * Math.abs(b), 1e-9);

// A stated number matches if it equals an evidence number within rounding, also allowing the common scalings
// (12.3% vs 0.123; $478.8 billion vs 478834000000).
export function numberSupported(values: number[], pool: number[]): boolean {
    return values.some((v) => pool.some((p) => close(v, p, 0.006) || close(v, p * 100, 0.006) || close(v * 100, p, 0.006)));
}

export function verifyFindings(findings: RawFinding[], known: Map<string, Evidence>, where: string, flags: string[]): Finding[] {
    const out: Finding[] = [];
    for (const f of findings) {
        const ids = checkIds(f.evidenceIds, known, where, flags);
        const short = f.statement.length > 90 ? `${f.statement.slice(0, 90)}…` : f.statement;
        if (f.type === 'fact') {
            if (!ids.length) { flags.push(`Removed an uncited fact in ${where}: "${short}"`); continue; }
            const pool = ids.flatMap((id) => evidenceNumbers(known.get(id)!));
            const bad = extractNumbers(f.statement).filter((n) => !numberSupported(n.values, pool));
            if (bad.length) { flags.push(`Removed a fact in ${where} with figures not found in its sources (${bad.map((b) => b.raw).join(', ')}): "${short}"`); continue; }
            out.push({ ...f, evidenceIds: ids });
        } else {
            out.push({ ...f, evidenceIds: ids, ...(ids.length ? {} : { flags: ['uncited'] }) });
        }
    }
    return out;
}

// Price levels the model proposes must sit near something real.
export function levelAnchors(o: { price: number | null; atr: number | null; technical: Record<string, unknown> | null; cited: Evidence[] }): number[] {
    const a: number[] = [];
    if (o.price !== null) {
        a.push(o.price);
        if (o.atr) for (let k = 0.5; k <= 4; k += 0.5) a.push(o.price - k * o.atr, o.price + k * o.atr);
    }
    const walk = (v: unknown, depth: number) => {
        if (depth > 5) return;
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) a.push(v);
        else if (Array.isArray(v)) v.slice(0, 200).forEach((x) => walk(x, depth + 1));
        else if (v && typeof v === 'object') Object.values(v).forEach((x) => walk(x, depth + 1));
    };
    walk(o.technical, 0);
    for (const e of o.cited) if (e.kind === 'technical' || e.kind === 'price' || e.kind === 'portfolio') walk(e.data, 0);
    return a;
}

export function isAnchored(level: number | null, anchors: number[], tolerance = 0.015): boolean | null {
    if (level === null) return null;
    return anchors.some((x) => close(level, x, tolerance));
}
