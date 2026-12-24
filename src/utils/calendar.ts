import type { Venue, Wedding, WeddingEvent } from '@/types';
import { coupleNames } from './format';

/**
 * Calendar generation — Google Calendar URL + RFC 5545 ICS file —
 * built entirely from the central wedding configuration.
 */
export interface CalendarEventInput {
  uid: string;
  title: string;
  description: string;
  location: string;
  start: string;
  end: string;
  timeZone?: string;
  url?: string;
}

export type CalendarPlatform = 'ios' | 'android' | 'desktop';

/**
 * Detect whether the guest is on iOS/iPadOS, Android, or desktop so mobile
 * devices prioritize opening the native calendar app via an .ics file rather
 * than redirecting to calendar.google.com in the mobile browser.
 * Note: iPadOS 13+ reports a Macintosh user agent with maxTouchPoints > 1.
 */
export function detectCalendarPlatform(
  nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
): CalendarPlatform {
  if (!nav) return 'desktop';
  const ua = nav.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Macintosh/i.test(ua) && (nav.maxTouchPoints ?? 0) > 1) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
}

export class CalendarError extends Error {}

const toUtcStamp = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new CalendarError(`Invalid date: ${iso}`);
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
};

export const venueAddress = (v: Venue) => `${v.name}, ${v.street}, ${v.postalCode} ${v.city}, ${v.region}, ${v.country}`;

export function findVenue(wedding: Wedding, event: WeddingEvent): Venue {
  const venue = wedding.venues.find((v) => v.id === event.venueId);
  if (!venue) throw new CalendarError(`Venue ${event.venueId} is not configured`);
  return venue;
}

/** The whole wedding day as one calendar entry (ceremony start → reception end). */
export function weddingCalendarEvent(wedding: Wedding, pageUrl?: string): CalendarEventInput {
  const venue = findVenue(wedding, wedding.ceremony);
  const names = coupleNames(wedding.couple);
  return {
    uid: `${wedding.id}@wedding.invalid`,
    title: `${names} — Wedding`,
    description: [
      `${wedding.ceremony.title}: arrive from ${new Date(wedding.ceremony.arrivalTime ?? wedding.ceremony.start).toLocaleTimeString('en-US', { timeZone: wedding.timeZone, hour: 'numeric', minute: '2-digit' })}.`,
      `${wedding.reception.title} follows at ${findVenue(wedding, wedding.reception).name}.`,
      `Dress code: ${wedding.dressCode.name}.`,
      pageUrl ? `Details: ${pageUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    location: venueAddress(venue),
    start: wedding.ceremony.arrivalTime ?? wedding.ceremony.start,
    end: wedding.reception.end,
    timeZone: wedding.timeZone,
    url: pageUrl,
  };
}

export function googleCalendarUrl(e: CalendarEventInput): string {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: e.title,
    dates: `${toUtcStamp(e.start)}/${toUtcStamp(e.end)}`,
    details: e.description,
    location: e.location,
  });
  if (e.timeZone) params.set('ctz', e.timeZone);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** Escape text per RFC 5545 §3.3.11 */
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

/** Fold lines longer than 75 octets (RFC 5545 §3.1). */
function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (rest.length > 74) {
    out.push(rest.slice(0, 74));
    rest = ` ${rest.slice(74)}`;
  }
  out.push(rest);
  return out.join('\r\n');
}

export function buildIcs(e: CalendarEventInput, nowMs = Date.now()): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Eva Coding Studio//Wedding Invitation//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...(e.timeZone ? [`X-WR-TIMEZONE:${esc(e.timeZone)}`] : []),
    'BEGIN:VEVENT',
    `UID:${e.uid}`,
    `DTSTAMP:${toUtcStamp(new Date(nowMs).toISOString())}`,
    `DTSTART:${toUtcStamp(e.start)}`,
    `DTEND:${toUtcStamp(e.end)}`,
    `SUMMARY:${esc(e.title)}`,
    `DESCRIPTION:${esc(e.description)}`,
    `LOCATION:${esc(e.location)}`,
    ...(e.url ? [`URL:${e.url}`] : []),
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(e.title)} is tomorrow`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}
