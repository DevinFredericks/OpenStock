// Exchange trading calendars: which days trade, session hours in the exchange's own time zone, and conversion
// between exchange-local times and UTC (daylight saving handled by the IANA zone, via Intl). Pure.
//
// Holidays are modelled for US exchanges (NYSE rules: fixed-date holidays shifted to the nearest weekday,
// Good Friday, and the 13:00 early closes). Other exchanges know their weekends and regular hours only; a holiday
// there shows up as "no new bar", which the freshness check reports as stale instead of hiding it.

export type ExchangeCalendar = {
    id: string;
    name: string;
    tz: string;
    open: string; // HH:MM local
    close: string; // HH:MM local
    weekend: number[]; // 0 = Sunday
    holidays: 'us' | 'none';
    alwaysOpen?: boolean; // crypto
};

const US: Omit<ExchangeCalendar, 'id' | 'name'> = { tz: 'America/New_York', open: '09:30', close: '16:00', weekend: [0, 6], holidays: 'us' };
const weekdays = (tz: string, open: string, close: string): Omit<ExchangeCalendar, 'id' | 'name'> => ({ tz, open, close, weekend: [0, 6], holidays: 'none' });

export const CALENDARS: Record<string, ExchangeCalendar> = {
    US: { id: 'US', name: 'US equities (NYSE / Nasdaq)', ...US },
    LSE: { id: 'LSE', name: 'London Stock Exchange', ...weekdays('Europe/London', '08:00', '16:30') },
    XETRA: { id: 'XETRA', name: 'Xetra / Frankfurt', ...weekdays('Europe/Berlin', '09:00', '17:30') },
    EURONEXT: { id: 'EURONEXT', name: 'Euronext', ...weekdays('Europe/Paris', '09:00', '17:30') },
    SIX: { id: 'SIX', name: 'SIX Swiss Exchange', ...weekdays('Europe/Zurich', '09:00', '17:30') },
    TSX: { id: 'TSX', name: 'Toronto Stock Exchange', ...weekdays('America/Toronto', '09:30', '16:00') },
    ASX: { id: 'ASX', name: 'ASX', ...weekdays('Australia/Sydney', '10:00', '16:00') },
    TSE: { id: 'TSE', name: 'Tokyo Stock Exchange', ...weekdays('Asia/Tokyo', '09:00', '15:30') },
    HKEX: { id: 'HKEX', name: 'Hong Kong Exchange', ...weekdays('Asia/Hong_Kong', '09:30', '16:00') },
    WSE: { id: 'WSE', name: 'Warsaw Stock Exchange', ...weekdays('Europe/Warsaw', '09:00', '17:00') },
    TADAWUL: { id: 'TADAWUL', name: 'Saudi Exchange (Tadawul)', tz: 'Asia/Riyadh', open: '10:00', close: '15:00', weekend: [5, 6], holidays: 'none' },
    CRYPTO: { id: 'CRYPTO', name: 'Crypto (24/7, UTC days)', tz: 'UTC', open: '00:00', close: '23:59', weekend: [], holidays: 'none', alwaysOpen: true },
};

// Exchange codes as stored on instruments (IBKR primary exchanges, Finnhub/Yahoo suffixes, common names).
const EXCHANGE_ALIASES: Record<string, string> = {
    NYSE: 'US', NASDAQ: 'US', AMEX: 'US', ARCA: 'US', NYSEARCA: 'US', BATS: 'US', CBOE: 'US', NMS: 'US', NYQ: 'US', NGM: 'US',
    NCM: 'US', PCX: 'US', ASE: 'US', ISLAND: 'US', SMART: 'US', US: 'US', IEX: 'US', OTC: 'US', PINK: 'US',
    LSE: 'LSE', LON: 'LSE', L: 'LSE',
    IBIS: 'XETRA', XETRA: 'XETRA', FWB: 'XETRA', FRA: 'XETRA', GER: 'XETRA', DE: 'XETRA', F: 'XETRA',
    SBF: 'EURONEXT', AEB: 'EURONEXT', ENEXT: 'EURONEXT', EURONEXT: 'EURONEXT', PAR: 'EURONEXT', AMS: 'EURONEXT', BRU: 'EURONEXT', PA: 'EURONEXT', AS: 'EURONEXT', BR: 'EURONEXT',
    EBS: 'SIX', SIX: 'SIX', SWX: 'SIX', VTX: 'SIX', SW: 'SIX',
    TSE: 'TSX', TSX: 'TSX', TOR: 'TSX', TO: 'TSX', VENTURE: 'TSX',
    ASX: 'ASX', AX: 'ASX',
    TSEJ: 'TSE', JPX: 'TSE', TYO: 'TSE', T: 'TSE',
    SEHK: 'HKEX', HKEX: 'HKEX', HKG: 'HKEX', HK: 'HKEX',
    GPW: 'WSE', WSE: 'WSE', WA: 'WSE',
    TADAWUL: 'TADAWUL', SAU: 'TADAWUL', SR: 'TADAWUL',
    CRYPTO: 'CRYPTO', BINANCE: 'CRYPTO', PAXOS: 'CRYPTO', CCC: 'CRYPTO',
};

// The calendar for an instrument, from its exchange, then its data symbol's suffix. null = unknown (not guessed).
export function calendarFor(exchange: string | null | undefined, opts: { dataSymbol?: string | null; assetType?: string | null } = {}): ExchangeCalendar | null {
    if (opts.assetType === 'crypto') return CALENDARS.CRYPTO;
    const ex = (exchange ?? '').trim().toUpperCase();
    if (EXCHANGE_ALIASES[ex]) return CALENDARS[EXCHANGE_ALIASES[ex]];
    const suffix = /\.([A-Z]{1,3})$/.exec((opts.dataSymbol ?? '').toUpperCase())?.[1];
    if (suffix && EXCHANGE_ALIASES[suffix]) return CALENDARS[EXCHANGE_ALIASES[suffix]];
    // A plain US-style ticker with no exchange: only when the symbol has no suffix at all
    if (!ex && opts.dataSymbol && /^[A-Z][A-Z0-9-]{0,9}$/.test(opts.dataSymbol.toUpperCase())) return CALENDARS.US;
    return null;
}

// ---- Dates ----

export type Ymd = string; // YYYY-MM-DD

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (y: number, m: number, d: number): Ymd => `${y}-${pad(m)}-${pad(d)}`;
const parse = (s: Ymd) => s.split('-').map(Number) as [number, number, number];
const utcDate = (s: Ymd) => { const [y, m, d] = parse(s); return new Date(Date.UTC(y, m - 1, d)); };
export const weekdayOf = (s: Ymd) => utcDate(s).getUTCDay();
export function addDays(s: Ymd, n: number): Ymd {
    const d = utcDate(s);
    d.setUTCDate(d.getUTCDate() + n);
    return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

// Local date and minutes-of-day of an instant in a time zone.
export function zoned(at: Date, tz: string): { date: Ymd; minutes: number; weekday: number } {
    const p = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
            .formatToParts(at).map((x) => [x.type, x.value]),
    );
    const date = ymd(Number(p.year), Number(p.month), Number(p.day));
    return { date, minutes: Number(p.hour) * 60 + Number(p.minute), weekday: weekdayOf(date) };
}

// The UTC instant of a local wall-clock time in a zone. Iterates on the zone offset, so daylight-saving days work;
// a time skipped by a spring-forward lands just after the gap.
export function zonedToUtc(date: Ymd, hhmm: string, tz: string): Date {
    const [y, m, d] = parse(date);
    const [hh, mm] = hhmm.split(':').map(Number);
    const target = Date.UTC(y, m - 1, d, hh, mm);
    let guess = target;
    for (let i = 0; i < 3; i++) {
        const z = zoned(new Date(guess), tz);
        const [zy, zm, zd] = parse(z.date);
        const asUtc = Date.UTC(zy, zm - 1, zd, Math.floor(z.minutes / 60), z.minutes % 60);
        const diff = target - asUtc;
        if (diff === 0) break;
        guess += diff;
    }
    return new Date(guess);
}

const toMinutes = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

// ---- US holidays (NYSE rules) ----

function nthWeekday(year: number, month: number, weekday: number, n: number): Ymd {
    const first = weekdayOf(ymd(year, month, 1));
    return ymd(year, month, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
}
function lastWeekday(year: number, month: number, weekday: number): Ymd {
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const last = weekdayOf(ymd(year, month, days));
    return ymd(year, month, days - ((last - weekday + 7) % 7));
}
// Anonymous Gregorian algorithm (Meeus/Jones/Butcher)
export function easterSunday(year: number): Ymd {
    const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return ymd(year, month, day);
}
// Saturday holidays move to Friday, Sunday holidays to Monday. NYSE exception: New Year's Day on a Saturday is
// not observed on the Friday before (that Friday is the last trading day of the year).
function observed(s: Ymd, isNewYear = false): Ymd | null {
    const wd = weekdayOf(s);
    if (wd === 6) return isNewYear ? null : addDays(s, -1);
    if (wd === 0) return addDays(s, 1);
    return s;
}

const usCache = new Map<number, { holidays: Map<Ymd, string>; early: Set<Ymd> }>();
export function usHolidays(year: number): { holidays: Map<Ymd, string>; early: Set<Ymd> } {
    const hit = usCache.get(year);
    if (hit) return hit;
    const h = new Map<Ymd, string>();
    const add = (d: Ymd | null, name: string) => { if (d) h.set(d, name); };
    add(observed(ymd(year, 1, 1), true), "New Year's Day");
    add(nthWeekday(year, 1, 1, 3), 'Martin Luther King Jr. Day');
    add(nthWeekday(year, 2, 1, 3), "Washington's Birthday");
    add(addDays(easterSunday(year), -2), 'Good Friday');
    add(lastWeekday(year, 5, 1), 'Memorial Day');
    if (year >= 2022) add(observed(ymd(year, 6, 19)), 'Juneteenth');
    add(observed(ymd(year, 7, 4)), 'Independence Day');
    add(nthWeekday(year, 9, 1, 1), 'Labor Day');
    const thanksgiving = nthWeekday(year, 11, 4, 4);
    add(thanksgiving, 'Thanksgiving Day');
    add(observed(ymd(year, 12, 25)), 'Christmas Day');
    // 13:00 early closes: July 3 and December 24 when they are ordinary weekdays, and the day after Thanksgiving
    const early = new Set<Ymd>();
    for (const d of [ymd(year, 7, 3), ymd(year, 12, 24), addDays(thanksgiving, 1)]) {
        const wd = weekdayOf(d);
        if (wd >= 1 && wd <= 5 && !h.has(d)) early.add(d);
    }
    const out = { holidays: h, early };
    usCache.set(year, out);
    return out;
}

export function holidayName(cal: ExchangeCalendar, date: Ymd): string | null {
    if (cal.holidays !== 'us') return null;
    return usHolidays(parse(date)[0]).holidays.get(date) ?? null;
}

export function isTradingDay(cal: ExchangeCalendar, date: Ymd): boolean {
    if (cal.alwaysOpen) return true;
    if (cal.weekend.includes(weekdayOf(date))) return false;
    return holidayName(cal, date) === null;
}

export function sessionHours(cal: ExchangeCalendar, date: Ymd): { open: string; close: string } | null {
    if (!isTradingDay(cal, date)) return null;
    if (cal.holidays === 'us' && usHolidays(parse(date)[0]).early.has(date)) return { open: cal.open, close: '13:00' };
    return { open: cal.open, close: cal.close };
}

export function previousTradingDay(cal: ExchangeCalendar, date: Ymd): Ymd {
    let d = addDays(date, -1);
    for (let i = 0; i < 15 && !isTradingDay(cal, d); i++) d = addDays(d, -1);
    return d;
}
export function nextTradingDay(cal: ExchangeCalendar, date: Ymd): Ymd {
    let d = addDays(date, 1);
    for (let i = 0; i < 15 && !isTradingDay(cal, d); i++) d = addDays(d, 1);
    return d;
}

export type MarketPhase = 'pre' | 'open' | 'post' | 'closed';

// Where the exchange is now. `pre` is the hours before the regular open on a trading day, `post` after the close.
export function marketPhase(cal: ExchangeCalendar, now: Date): { phase: MarketPhase; date: Ymd; minutes: number } {
    const z = zoned(now, cal.tz);
    if (cal.alwaysOpen) return { phase: 'open', date: z.date, minutes: z.minutes };
    const hours = sessionHours(cal, z.date);
    if (!hours) return { phase: 'closed', date: z.date, minutes: z.minutes };
    if (z.minutes < toMinutes(hours.open)) return { phase: 'pre', date: z.date, minutes: z.minutes };
    if (z.minutes < toMinutes(hours.close)) return { phase: 'open', date: z.date, minutes: z.minutes };
    return { phase: 'post', date: z.date, minutes: z.minutes };
}

// The most recent session whose close has passed: the date the latest complete daily bar should carry.
export function lastCompletedSession(cal: ExchangeCalendar, now: Date): Ymd {
    const { phase, date } = marketPhase(cal, now);
    if (cal.alwaysOpen) return addDays(date, -1);
    if (phase === 'post') return date;
    return previousTradingDay(cal, date);
}

// Whether a bar dated `date` is still forming (its session has not closed yet).
export function isSessionInProgress(cal: ExchangeCalendar, date: Ymd, now: Date): boolean {
    const { phase, date: today } = marketPhase(cal, now);
    if (cal.alwaysOpen) return date >= today;
    return date === today ? phase === 'open' || phase === 'pre' : date > today;
}
