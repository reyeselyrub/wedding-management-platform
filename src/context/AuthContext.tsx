import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { appConfig } from '@/config/app.config';
import { authService, ServiceError, type SignInCredentials } from '@/services';
import type { MfaPendingState, Permission, Role, Session } from '@/types';

/**
 * Dashboard session state + permission helper.
 *
 * Security invariants (Phase 3A):
 * - Strictly separates `session` (demo or AAL2-verified dashboard session) from
 *   `mfaPending` (valid AAL1 password session awaiting Phase 3B TOTP verification).
 * - AAL1 users NEVER receive a populated `session` or dashboard permissions.
 * - Never stores session identifiers, JWTs, refresh tokens, or passwords in
 *   `localStorage` or `sessionStorage`.
 * - `can()` only drives UI; server-side middleware and PostgreSQL RLS enforce
 *   all authorization decisions.
 */
interface AuthValue {
  session: Session | null;
  mfaPending: MfaPendingState | null;
  loading: boolean;
  signIn: (credentials: SignInCredentials) => Promise<'authenticated' | 'mfa_required'>;
  signInDemo: (role: Role) => Promise<void>;
  signOut: () => Promise<void>;
  refreshSession: () => Promise<void>;
  applyServerSession: (next: Session) => 'authenticated' | 'mfa_required';
  selectActiveWedding: (weddingId: string) => Promise<void>;
  can: (permission: Permission) => boolean;
}

const AuthContext = createContext<AuthValue | null>(null);

function splitServerSession(raw: Session | null): { session: Session | null; mfaPending: MfaPendingState | null } {
  if (!raw) return { session: null, mfaPending: null };
  // Never accept a demo session outside explicit demo mode.
  if (!appConfig.demoMode && raw.kind !== 'server') {
    return { session: null, mfaPending: null };
  }
  if (raw.kind === 'server' && (raw.mfaRequired === true || raw.aal !== 'aal2')) {
    return {
      session: null,
      mfaPending: {
        aal: 'aal1',
        user: {
          id: raw.user.id,
          name: raw.user.name,
          email: raw.user.email,
        },
        issuedAt: raw.issuedAt,
        expiresAt: raw.expiresAt,
      },
    };
  }
  return { session: raw, mfaPending: null };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [mfaPending, setMfaPending] = useState<MfaPendingState | null>(null);
  const [loading, setLoading] = useState(true);

  const loadSession = useCallback(async () => {
    try {
      const next = await authService.getSession();
      const split = splitServerSession(next);
      setSession(split.session);
      setMfaPending(split.mfaPending);
    } catch {
      setSession(null);
      setMfaPending(null);
    }
  }, []);

  useEffect(() => {
    let active = true;
    authService
      .getSession()
      .then((s) => {
        if (!active) return;
        const split = splitServerSession(s);
        setSession(split.session);
        setMfaPending(split.mfaPending);
      })
      .catch(() => {
        if (!active) return;
        setSession(null);
        setMfaPending(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const signIn = useCallback(async (credentials: SignInCredentials): Promise<'authenticated' | 'mfa_required'> => {
    const next = await authService.signIn(credentials);
    if (next.kind !== 'server') {
      throw new ServiceError('UNAUTHENTICATED', 'Invalid authentication session returned by server.');
    }
    const split = splitServerSession(next);
    setSession(split.session);
    setMfaPending(split.mfaPending);
    return split.mfaPending ? 'mfa_required' : 'authenticated';
  }, []);

  const signInDemo = useCallback(async (role: Role) => {
    if (!appConfig.demoMode || !authService.signInDemo) {
      throw new ServiceError('FORBIDDEN', 'Demo sign-in is disabled in this environment.');
    }
    const demoSession = await authService.signInDemo(role);
    setMfaPending(null);
    setSession(demoSession);
  }, []);

  const signOut = useCallback(async () => {
    await authService.signOut();
    setSession(null);
    setMfaPending(null);
  }, []);

  const applyServerSession = useCallback((next: Session): 'authenticated' | 'mfa_required' => {
    if (next.kind !== 'server') {
      throw new ServiceError('UNAUTHENTICATED', 'Invalid authentication session returned by server.');
    }
    const split = splitServerSession(next);
    setSession(split.session);
    setMfaPending(split.mfaPending);
    return split.mfaPending ? 'mfa_required' : 'authenticated';
  }, []);

  const selectActiveWedding = useCallback(
    async (weddingId: string) => {
      if (!authService.selectActiveWedding) return;
      await authService.selectActiveWedding(weddingId);
      await loadSession();
    },
    [loadSession],
  );

  const can = useCallback((p: Permission) => !!session?.permissions.includes(p), [session]);

  const value = useMemo(
    () => ({
      session,
      mfaPending,
      loading,
      signIn,
      signInDemo,
      signOut,
      refreshSession: loadSession,
      applyServerSession,
      selectActiveWedding,
      can,
    }),
    [session, mfaPending, loading, signIn, signInDemo, signOut, loadSession, applyServerSession, selectActiveWedding, can],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
