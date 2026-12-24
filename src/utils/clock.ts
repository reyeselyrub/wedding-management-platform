import { appConfig } from '@/config/app.config';

/**
 * Application clock.
 *
 * Everything time-sensitive (countdown, RSVP deadline checks in the mock
 * services, "needs follow-up" logic) asks this clock for "now" instead of
 * calling `Date.now()` directly. In explicit demo mode only, the presenter can
 * time-travel (e.g. to the wedding day) to demonstrate every state.
 *
 * Outside demo mode, overrides and `sessionStorage` are completely eliminated
 * at build time via `__IS_DEMO_BUILD__` so client-side storage cannot alter
 * the application clock.
 */
const STORAGE_KEY = 'ai:demo-clock';
type Listener = () => void;
const listeners = new Set<Listener>();

function isDemoClockEnabled(): boolean {
  return __IS_DEMO_BUILD__ && appConfig.demoMode;
}

let override: number | null = readOverride();
let overrideSetAt = performance.now();

function readOverride(): number | null {
  if (!isDemoClockEnabled()) return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export const clock = {
  now(): number {
    if (!isDemoClockEnabled() || override === null) return Date.now();
    return override + (performance.now() - overrideSetAt);
  },
  isOverridden(): boolean {
    return isDemoClockEnabled() && override !== null;
  },
  /** Demo only. Ignored outside demo mode. Pass `null` to return to real time. */
  setOverride(epochMs: number | null) {
    if (!isDemoClockEnabled()) return;
    override = epochMs;
    overrideSetAt = performance.now();
    try {
      if (epochMs === null) sessionStorage.removeItem(STORAGE_KEY);
      else sessionStorage.setItem(STORAGE_KEY, String(epochMs));
    } catch {
      /* storage unavailable — override lasts for this page view only */
    }
    listeners.forEach((l) => l());
  },
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
