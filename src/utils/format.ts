/** Locale-aware formatting helpers. All wedding times are displayed in the wedding's time zone. */
const LOCALE = 'en-US';

const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(timeZone: string | undefined, options: Intl.DateTimeFormatOptions) {
  const key = `${timeZone}|${JSON.stringify(options)}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(LOCALE, { ...options, timeZone });
    cache.set(key, f);
  }
  return f;
}

const toDate = (iso: string | number | Date) => (iso instanceof Date ? iso : new Date(iso));

/** "Saturday, June 12, 2027" */
export const formatLongDate = (iso: string, timeZone?: string) =>
  fmt(timeZone, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(toDate(iso));

/** "June 12, 2027" */
export const formatDate = (iso: string | number, timeZone?: string) =>
  fmt(timeZone, { year: 'numeric', month: 'long', day: 'numeric' }).format(toDate(iso));

/** "Jun 12" */
export const formatShortDate = (iso: string | number, timeZone?: string) =>
  fmt(timeZone, { month: 'short', day: 'numeric' }).format(toDate(iso));

/** "Jun 12, 2027, 4:00 PM" */
export const formatDateTime = (iso: string | number, timeZone?: string) =>
  fmt(timeZone, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(toDate(iso));

/** "4:00 PM" */
export const formatTime = (iso: string, timeZone?: string) =>
  fmt(timeZone, { hour: 'numeric', minute: '2-digit' }).format(toDate(iso));

/** "12 · 06 · 2027" — stationery-style numeric date. */
export const formatStationeryDate = (iso: string, timeZone?: string) => {
  const parts = fmt(timeZone, { day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(toDate(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('day')} · ${get('month')} · ${get('year')}`;
};

/** ISO calendar date (YYYY-MM-DD) → "April 15, 2027" without time-zone drift. */
export const formatCalendarDate = (isoDate: string) => {
  const [y, m, d] = isoDate.split('-').map(Number);
  return fmt('UTC', { year: 'numeric', month: 'long', day: 'numeric' }).format(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1));
};

/** "3 days ago" style relative time. */
export const formatRelative = (iso: string, now: number) => {
  const diff = toDate(iso).getTime() - now;
  const rtf = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' });
  const abs = Math.abs(diff);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (abs < hour) return rtf.format(Math.round(diff / minute), 'minute');
  if (abs < day) return rtf.format(Math.round(diff / hour), 'hour');
  if (abs < 30 * day) return rtf.format(Math.round(diff / day), 'day');
  return formatShortDate(iso);
};

export const formatPercent = (value: number) => `${Math.round(value * 100)}%`;

export const pluralize = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`.trim();

export const coupleNames = (c: { partnerOne: { firstName: string }; partnerTwo: { firstName: string } }, joiner = '&') =>
  `${c.partnerOne.firstName} ${joiner} ${c.partnerTwo.firstName}`;
