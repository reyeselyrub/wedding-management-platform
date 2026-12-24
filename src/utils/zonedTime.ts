/**
 * Helpers for editing wall-clock dates/times in the venue's time zone while
 * storing ISO 8601 strings with an explicit offset (e.g. 2027-06-12T16:00:00+02:00).
 * The offset is recomputed from the IANA zone so moving the date across a DST
 * change stays correct.
 */

/** "2027-06-12T16:00:00+02:00" → "2027-06-12" (wall-clock date as written). */
export const datePart = (iso: string) => iso.slice(0, 10);
/** "2027-06-12T16:00:00+02:00" → "16:00". */
export const timePart = (iso: string) => iso.slice(11, 16);

function offsetFor(date: string, time: string, timeZone: string): string {
  // Treat the wall-clock time as UTC to get an instant close to the real one, then ask the zone for its offset.
  const guess = new Date(`${date}T${time}:00Z`);
  if (Number.isNaN(guess.getTime())) return '+00:00';
  const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(guess).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(part);
  return m ? `${m[1]}:${m[2] ?? '00'}` : '+00:00';
}

/** Build an ISO string for a wall-clock date + time in `timeZone`. */
export function zonedIso(date: string, time: string, timeZone: string): string {
  return `${date}T${time}:00${offsetFor(date, time, timeZone)}`;
}

export const withTime = (iso: string, time: string, timeZone: string) => zonedIso(datePart(iso), time, timeZone);
export const withDate = (iso: string, date: string, timeZone: string) => zonedIso(date, timePart(iso), timeZone);

/** Shift the wall-clock date of `iso` by whole days, keeping its time. */
export function shiftDays(iso: string, days: number, timeZone: string): string {
  if (!days) return iso;
  const d = new Date(`${datePart(iso)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return withDate(iso, d.toISOString().slice(0, 10), timeZone);
}

export function daysBetween(fromDate: string, toDate: string): number {
  return Math.round((new Date(`${toDate}T00:00:00Z`).getTime() - new Date(`${fromDate}T00:00:00Z`).getTime()) / 86_400_000);
}
