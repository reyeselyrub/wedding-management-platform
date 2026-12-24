import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { errorMessage, isServiceError, weddingService } from '@/services';
import type { Wedding } from '@/types';

/**
 * Provides the single wedding object to every component.
 * Components NEVER import wedding.config.ts directly — they read from here,
 * so dashboard edits (and, in Phase 2, server data) propagate everywhere.
 */
interface WeddingValue {
  wedding: Wedding | null;
  refresh: () => Promise<void>;
  /** Website editor preview: temporarily show unsaved content. */
  setPreview: (w: Wedding | null) => void;
  /** Phase 4B: hydrate guest-safe wedding projection after verified invitation / guest session. */
  setGuestWedding: (w: Wedding | null) => void;
  /** True while unsaved editor content is being shown. */
  previewing: boolean;
}

const WeddingContext = createContext<WeddingValue | null>(null);

export function WeddingProvider({
  children,
  fallback,
  allowUnloaded = false,
}: {
  children: ReactNode;
  fallback: ReactNode;
  /**
   * Permits rendering auth/dashboard/invite routes even when public wedding
   * metadata is private (401/404) or awaiting invitation verification.
   */
  allowUnloaded?: boolean;
}) {
  const [saved, setSaved] = useState<Wedding | null>(null);
  const [guestWedding, setGuestWedding] = useState<Wedding | null>(null);
  const [preview, setPreview] = useState<Wedding | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [settled, setSettled] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setSaved(await weddingService.getWedding());
      setError(null);
    } catch (e) {
      if (isServiceError(e) && (e.code === 'UNAUTHENTICATED' || e.code === 'FORBIDDEN' || e.code === 'NOT_FOUND')) {
        setSaved(null);
        setPreview(null);
      }
      setError(e);
    } finally {
      setSettled(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const activeWedding = preview ?? saved ?? guestWedding;

  if (!settled) return <>{fallback}</>;

  if (!allowUnloaded) {
    if (error && !activeWedding) {
      const isPrivate = isServiceError(error) && (error.code === 'UNAUTHENTICATED' || error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND');
      const detail =
        isServiceError(error) && error.code === 'NOT_CONFIGURED'
          ? errorMessage(error)
          : isPrivate
            ? 'This wedding website is private. Please open the personal invitation link sent to you.'
            : 'We couldn’t load the wedding details. Please refresh the page.';
      return (
        <main id="main" role="alert" style={{ padding: '4rem 1.5rem', textAlign: 'center', maxWidth: '34rem', margin: '0 auto' }}>
          <h1 style={{ fontFamily: 'var(--font-display)', fontSize: '1.9rem', marginBottom: '0.75rem' }}>
            {isPrivate ? 'Private Wedding Invitation' : 'Unable to load wedding'}
          </h1>
          <p>{detail}</p>
        </main>
      );
    }
    if (!activeWedding) return <>{fallback}</>;
  }

  return (
    <WeddingContext.Provider
      value={{
        wedding: activeWedding,
        refresh,
        setPreview,
        setGuestWedding,
        previewing: preview !== null,
      }}
    >
      {children}
    </WeddingContext.Provider>
  );
}

export function useOptionalWedding(): Wedding | null {
  const ctx = useContext(WeddingContext);
  return ctx?.wedding ?? null;
}

export function useWedding() {
  const ctx = useContext(WeddingContext);
  if (!ctx || !ctx.wedding) throw new Error('useWedding must be used inside <WeddingProvider>');
  return ctx.wedding;
}

export function useWeddingActions() {
  const ctx = useContext(WeddingContext);
  if (!ctx) throw new Error('useWeddingActions must be used inside <WeddingProvider>');
  return {
    refresh: ctx.refresh,
    setPreview: ctx.setPreview,
    setGuestWedding: ctx.setGuestWedding,
    previewing: ctx.previewing,
  };
}
