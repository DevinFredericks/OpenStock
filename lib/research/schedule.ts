// When scheduled briefings are due. Pure. Market-session slots reuse the Phase 3 calendar logic (time zones, DST,
// US holidays and early closes); weekly deep research and crypto weekend updates are wall-clock times in a time
// zone. A slot runs once (its id is unique per user); a slot missed for longer than its grace window is skipped.

import { CALENDARS, zoned, zonedToUtc, weekdayOf, type ExchangeCalendar } from '@/lib/market-history/calendar';
import { slotsFor, GRACE_MINUTES } from '@/lib/analysis/schedule';
import type { BriefingKind } from '@/lib/research/engine.server';

export type BriefingSchedule = {
    enabled: boolean;
    calendar: string;
    preMarketMinutes: number | null;
    intradayEveryMinutes: number | null;
    postMarketMinutes: number | null;
    weekly: { weekday: number; time: string } | null;
    cryptoWeekend: { times: string[]; tz: string } | null;
};

export type BriefingSlot = { id: string; kind: Exclude<BriefingKind, 'manual'>; at: Date };

const WEEKLY_GRACE_MIN = 6 * 60;
const CRYPTO_GRACE_MIN = 3 * 60;

export function calendarWarning(calId: string): string | null {
    const cal = CALENDARS[calId];
    if (!cal) return `Unknown calendar ${calId}`;
    if (cal.holidays === 'none' && !cal.alwaysOpen) return `${cal.name}: exchange holidays are not modelled, so briefings may run on holidays. Only weekends are skipped.`;
    return null;
}

export function briefingSlotsFor(s: BriefingSchedule, date: string): BriefingSlot[] {
    const cal: ExchangeCalendar = CALENDARS[s.calendar] ?? CALENDARS.US;
    const out: BriefingSlot[] = slotsFor(cal, date, { preMarketMinutes: s.preMarketMinutes, intradayEveryMinutes: s.intradayEveryMinutes, postMarketMinutes: s.postMarketMinutes })
        .map((x) => ({ id: `brief:${x.id}`, kind: x.kind, at: x.at }));
    if (s.weekly && weekdayOf(date) === s.weekly.weekday) out.push({ id: `brief:${cal.id}:${date}:weekly:${s.weekly.time}`, kind: 'weekly', at: zonedToUtc(date, s.weekly.time, cal.tz) });
    if (s.cryptoWeekend && [0, 6].includes(weekdayOf(date))) for (const t of s.cryptoWeekend.times) out.push({ id: `brief:CRYPTO:${date}:crypto_weekend:${t}`, kind: 'crypto_weekend', at: zonedToUtc(date, t, s.cryptoWeekend.tz) });
    return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

const graceMs = (s: BriefingSchedule, k: BriefingSlot['kind']) => (k === 'weekly' ? WEEKLY_GRACE_MIN : k === 'crypto_weekend' ? CRYPTO_GRACE_MIN : k === 'intraday' ? (s.intradayEveryMinutes ?? 0) : GRACE_MINUTES[k]) * 60_000;

export function dueBriefing(s: BriefingSchedule, now: Date): BriefingSlot | null {
    if (!s.enabled) return null;
    const cal = CALENDARS[s.calendar] ?? CALENDARS.US;
    const dates = new Set([zoned(now, cal.tz).date, ...(s.cryptoWeekend ? [zoned(now, s.cryptoWeekend.tz).date] : [])]);
    let due: BriefingSlot | null = null;
    for (const d of dates) for (const slot of briefingSlotsFor(s, d)) {
        if (slot.at > now || now.getTime() >= slot.at.getTime() + graceMs(s, slot.kind)) continue;
        if (!due || slot.at > due.at) due = slot;
    }
    return due;
}

export function nextBriefing(s: BriefingSchedule, now: Date): BriefingSlot | null {
    const cal = CALENDARS[s.calendar] ?? CALENDARS.US;
    let date = zoned(now, cal.tz).date;
    for (let i = 0; i < 15; i++) {
        const x = briefingSlotsFor(s, date).find((b) => b.at > now);
        if (x) return x;
        const d = new Date(`${date}T12:00:00Z`);
        d.setUTCDate(d.getUTCDate() + 1);
        date = d.toISOString().slice(0, 10);
    }
    return null;
}
