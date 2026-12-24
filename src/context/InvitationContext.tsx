import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { invitationService, ServiceError } from '@/services';
import type { InvitationContext as InvitationData } from '@/types';
import { isServiceError } from '@/services/errors';
import { useWeddingActions } from './WeddingContext';

/**
 * Resolves either a URL invitation token (POSTed in body in API mode, then
 * immediately scrubbed from browser history) OR an existing HttpOnly guest
 * session cookie on reload (`/invite`, `/rsvp`).
 */
type State =
  | { status: 'public'; token: null; data: null }
  | { status: 'loading'; token: string | null; data: null }
  | { status: 'ready'; token: string | null; data: InvitationData }
  | { status: 'error'; token: string | null; data: null; error: ServiceError | Error };

interface InvitationValue {
  state: State;
  reload: () => Promise<void>;
}

const Ctx = createContext<InvitationValue | null>(null);

// Single-flight deduplication prevents React StrictMode double-effect from firing two
// racing POST /guest/invitations/verify requests that overwrite each other's guest cookie/CSRF.
const inFlightVerifications = new Map<string, Promise<Awaited<ReturnType<NonNullable<typeof invitationService.verifyGuestInvitation>>>>>();

export function InvitationProvider({
  token,
  allowSessionRestore = false,
  requireSessionWhenNoToken = false,
  scrubUrlTo,
  children,
}: {
  token: string | null;
  /** When true and no URL token is present, checks the HttpOnly guest session cookie. */
  allowSessionRestore?: boolean;
  /** When true (e.g. `/invite`), missing guest session shows controlled error instead of public mode. */
  requireSessionWhenNoToken?: boolean;
  /** Path to replace the sensitive `/invite/:token` URL with after verification succeeds. */
  scrubUrlTo?: string;
  children: ReactNode;
}) {
  const { setGuestWedding } = useWeddingActions();
  const [state, setState] = useState<State>(() =>
    token || allowSessionRestore
      ? { status: 'loading', token, data: null }
      : { status: 'public', token: null, data: null },
  );

  const load = useCallback(async () => {
    // 1. Token presented in URL -> verify via POST body (API mode) or mock resolveToken (demo mode)
    if (token) {
      setState((s) => (s.status === 'ready' && s.token === token ? s : { status: 'loading', token, data: null }));
      try {
        if (invitationService.verifyGuestInvitation) {
          let promise = inFlightVerifications.get(token);
          if (!promise) {
            promise = invitationService.verifyGuestInvitation(token);
            inFlightVerifications.set(token, promise);
            promise
              .finally(() => {
                // Keep settled entry briefly across StrictMode's synchronous remount tick, then clear.
                setTimeout(() => inFlightVerifications.delete(token), 1500);
              })
              .catch(() => {
                // Handled by the awaiting try/catch below; avoid duplicate unhandledrejection logs.
              });
          }
          const verified = await promise;
          if (verified.wedding) {
            setGuestWedding(verified.wedding);
          }
          // Scrub bearer token from browser address bar & history without triggering reload.
          if (scrubUrlTo && typeof window !== 'undefined' && window.history?.replaceState) {
            window.history.replaceState(null, '', scrubUrlTo);
          }
          setState({ status: 'ready', token: null, data: verified.invitation });
        } else {
          const data = await invitationService.resolveToken(token);
          setState({ status: 'ready', token, data });
        }
      } catch (e) {
        setGuestWedding(null);
        setState({
          status: 'error',
          token: null,
          data: null,
          error: isServiceError(e) || e instanceof Error ? e : new Error(String(e)),
        });
      }
      return;
    }

    // 2. Clean URL (`/invite` or `/rsvp`) -> restore from isolated HttpOnly guest session cookie in API mode
    if (allowSessionRestore && invitationService.getActiveGuestSession) {
      setState({ status: 'loading', token: null, data: null });
      try {
        const res = await invitationService.getActiveGuestSession();
        if (res.active && res.invitation) {
          if (res.wedding) {
            setGuestWedding(res.wedding);
          }
          setState({ status: 'ready', token: null, data: res.invitation });
          return;
        }
        setGuestWedding(null);
        if (requireSessionWhenNoToken) {
          setState({
            status: 'error',
            token: null,
            data: null,
            error: new ServiceError('NOT_FOUND', 'Please open the personal invitation link sent to you.'),
          });
        } else {
          setState({ status: 'public', token: null, data: null });
        }
      } catch (e) {
        setGuestWedding(null);
        const err = isServiceError(e) || e instanceof Error ? e : new Error(String(e));
        const isExplicitSessionTermination = isServiceError(err) && (err.code === 'EXPIRED' || err.code === 'REVOKED');
        if (!requireSessionWhenNoToken && !isExplicitSessionTermination) {
          setState({ status: 'public', token: null, data: null });
        } else {
          setState({
            status: 'error',
            token: null,
            data: null,
            error: err,
          });
        }
      }
      return;
    }

    setState({ status: 'public', token: null, data: null });
  }, [token, allowSessionRestore, requireSessionWhenNoToken, scrubUrlTo, setGuestWedding]);

  useEffect(() => {
    void load();
  }, [load]);

  return <Ctx.Provider value={{ state, reload: load }}>{children}</Ctx.Provider>;
}

export function useInvitation() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useInvitation must be used inside <InvitationProvider>');
  return ctx;
}
