// When scheduled analysis runs are due. Pure: exchange calendar, time zone and DST come from the calendar module,
// so "60 minutes before the open" is 08:30 New York time in winter and summer alike, and nothing runs on holidays.
//
// Slots on a trading day: pre-market (open - N min), intraday (every N min after the open, before the close),
// post-market (close + N min; early closes respected). A slot is due from its time until its grace window ends.
// If the computer was asleep or the server stopped for longer than the grace window, the slot is skipped, not
// replayed later: only the most recent due slot runs, once (the slot id is unique per user).

import { isTradingDay, sessionHours, zoned, zonedToUtc, type ExchangeCalendar, type Ymd } from '@/lib/market-history/calendar';

export type SlotKind = 'pre_market' | 'intraday' | 'post_market';
export type Slot = { id: string; kind: SlotKind; at: Date };
export type ScheduleConfig = { preMarketMinutes: number | null; intradayEveryMinutes: number | null; postMarketMinutes: number | null };

export const GRACE_MINUTES: Record<SlotKind, number> = { pre_market: 90, intraday: 0, post_market: 180 }; // intraday: until the next slot

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function slotsFor(cal: ExchangeCalendar, date: Ymd, cfg: ScheduleConfig): Slot[] {
    if (cal.alwaysOpen || !isTradingDay(cal, date)) return [];
    const h = sessionHours(cal, date);
    if (!h) return [];
    const open = toMin(h.open);
    const close = toMin(h.close);
    const out: Slot[] = [];
    const add = (kind: SlotKind, m: number) => {
        if (m < 0 || m >= 24 * 60) return;
        out.push({ id: `${cal.id}:${date}:${kind}:${hhmm(m)}`, kind, at: zonedToUtc(date, hhmm(m), cal.tz) });
    };
    if (cfg.preMarketMinutes) add('pre_market', open - cfg.preMarketMinutes);
    if (cfg.intradayEveryMinutes) for (let m = open + cfg.intradayEveryMinutes; m < close; m += cfg.intradayEveryMinutes) add('intraday', m);
    if (cfg.postMarketMinutes) add('post_market', close + cfg.postMarketMinutes);
    return out;
}

// The slot to run now, if any: the latest one whose time has passed and whose grace window has not.
export function dueSlot(cal: ExchangeCalendar, cfg: ScheduleConfig, now: Date): Slot | null {
    const { date } = zoned(now, cal.tz);
    const slots = slotsFor(cal, date, cfg);
    let due: Slot | null = null;
    for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        if (s.at > now) break;
        const graceMs = s.kind === 'intraday' ? (cfg.intradayEveryMinutes ?? 0) * 60_000 : GRACE_MINUTES[s.kind] * 60_000;
        const end = new Date(s.at.getTime() + graceMs);
        if (now < end) due = s;
    }
    return due;
}

// Next slot after `now` (for display), looking ahead up to two weeks of sessions.
export function nextSlot(cal: ExchangeCalendar, cfg: ScheduleConfig, now: Date): Slot | null {
    let { date } = zoned(now, cal.tz);
    for (let i = 0; i < 15; i++) {
        const s = slotsFor(cal, date, cfg).find((x) => x.at > now);
        if (s) return s;
        const d = new Date(`${date}T12:00:00Z`);
        d.setUTCDate(d.getUTCDate() + 1);
        date = d.toISOString().slice(0, 10);
    }
    return null;
}
