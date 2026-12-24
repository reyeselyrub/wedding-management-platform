/**
 * Presenter controls for the MOCK backend (demo mode only).
 * Lets you demonstrate loading and failure states on demand.
 */
export interface DemoSettings {
  /** Every mock request fails with a network error. */
  simulateNetworkFailure: boolean;
  /** Adds ~2s to each request so loading states are visible. */
  slowNetwork: boolean;
}

const KEY = 'ai:demo-settings';
const listeners = new Set<() => void>();
let state: DemoSettings = read();

function read(): DemoSettings {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) return { simulateNetworkFailure: false, slowNetwork: false, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { simulateNetworkFailure: false, slowNetwork: false };
}

export const demoSettings = {
  get: () => state,
  set(patch: Partial<DemoSettings>) {
    state = { ...state, ...patch };
    try {
      sessionStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* ignore */
    }
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
