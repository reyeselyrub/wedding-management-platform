import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMediaQuery } from '@/hooks/useMediaQuery';

/**
 * Motion preference = OS `prefers-reduced-motion` OR an explicit override
 * (demo toggle / future guest setting). Sets `data-motion` on <html> so CSS
 * and JS share one source of truth.
 */
type Override = 'reduced' | 'full' | null;

interface MotionValue {
  reduced: boolean;
  systemReduced: boolean;
  override: Override;
  setOverride: (o: Override) => void;
}

const KEY = 'ai:motion-override';
const MotionContext = createContext<MotionValue | null>(null);

export function MotionProvider({ children }: { children: ReactNode }) {
  const systemReduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [override, setOverrideState] = useState<Override>(() => {
    try {
      const v = sessionStorage.getItem(KEY);
      return v === 'reduced' || v === 'full' ? v : null;
    } catch {
      return null;
    }
  });
  const reduced = override ? override === 'reduced' : systemReduced;

  useEffect(() => {
    document.documentElement.dataset.motion = reduced ? 'reduced' : 'full';
  }, [reduced]);

  const setOverride = useCallback((o: Override) => {
    setOverrideState(o);
    try {
      if (o) sessionStorage.setItem(KEY, o);
      else sessionStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo(() => ({ reduced, systemReduced, override, setOverride }), [reduced, systemReduced, override, setOverride]);
  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}

export function useMotion() {
  const ctx = useContext(MotionContext);
  if (!ctx) throw new Error('useMotion must be used inside <MotionProvider>');
  return ctx;
}
