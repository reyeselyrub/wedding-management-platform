export interface CountdownParts {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

export type CountdownPhase = 'upcoming' | 'today' | 'past';

export interface CountdownState {
  phase: CountdownPhase;
  parts: CountdownParts;
}

/** Calendar day (YYYY-MM-DD) of an instant in a given IANA zone. */
function dayKey(epochMs: number, timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(epochMs);
}

/**
 * Pure countdown calculation (easy to unit-test).
 * - `upcoming` until the wedding calendar day begins in the wedding's time zone
 * - `today` for the whole wedding day (in the wedding's time zone)
 * - `past` afterwards
 */
export function computeCountdown(targetIso: string, nowMs: number, timeZone: string): CountdownState {
  const target = new Date(targetIso).getTime();
  const sameDay = dayKey(target, timeZone) === dayKey(nowMs, timeZone);
  if (sameDay) return { phase: 'today', parts: split(Math.max(0, target - nowMs)) };
  if (nowMs > target) return { phase: 'past', parts: split(nowMs - target) };
  return { phase: 'upcoming', parts: split(target - nowMs) };
}

function split(ms: number): CountdownParts {
  const total = Math.floor(ms / 1000);
  return {
    days: Math.floor(total / 86_400),
    hours: Math.floor((total % 86_400) / 3_600),
    minutes: Math.floor((total % 3_600) / 60),
    seconds: total % 60,
  };
}
