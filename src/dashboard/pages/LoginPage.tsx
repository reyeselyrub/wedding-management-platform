import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { DemoLogin } from '@/demo/runtime';
import { Monogram } from '@/components/ornaments/Monogram';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { LoadingState } from '@/components/ui/States';
import { appConfig } from '@/config/app.config';
import { useAuth } from '@/context/AuthContext';
import { useOptionalWedding } from '@/context/WeddingContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { authService } from '@/services';
import { errorMessage } from '@/services/errors';
import type { MfaEnrollmentChallenge, MfaRecoveryTicket, MfaStatusResponse } from '@/types';
import { coupleNames } from '@/utils/format';
import styles from './LoginPage.module.css';

/**
 * Strictly validates post-login redirect targets to internal `/dashboard` paths only
 * (prevents open redirects to external or protocol-relative URLs).
 */
function resolveSafeReturnPath(raw: string | null): string {
  if (!raw) return '/dashboard';
  if (raw.startsWith('/dashboard') && !raw.startsWith('//') && !raw.includes('\\')) {
    return raw;
  }
  return '/dashboard';
}

function qrCodeImageSrc(qrCodeSvg: string): string {
  const trimmed = qrCodeSvg.trim();
  if (trimmed.startsWith('data:image/')) return trimmed;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
}

function MfaGatePanel({ onElevated }: { onElevated: () => void }) {
  const { mfaPending, applyServerSession, signOut } = useAuth();
  const [status, setStatus] = useState<MfaStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [enrollment, setEnrollment] = useState<MfaEnrollmentChallenge | null>(null);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [activeFactorId, setActiveFactorId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // MFA Recovery panel state (strictly auditable request; never bypasses MFA)
  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryReason, setRecoveryReason] = useState('');
  const [recoveryTicket, setRecoveryTicket] = useState<MfaRecoveryTicket | null>(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);

  const loadMfaState = async () => {
    if (!authService.getMfaStatus) {
      setLoadingStatus(false);
      return;
    }
    setLoadingStatus(true);
    setError(null);
    try {
      const mfaStatus = await authService.getMfaStatus();
      setStatus(mfaStatus);

      if (mfaStatus.hasVerifiedFactor && mfaStatus.verifiedFactors[0] && authService.createMfaChallenge) {
        const primary = mfaStatus.verifiedFactors[0];
        setActiveFactorId(primary.id);
        setEnrollment(null);
        const challenge = await authService.createMfaChallenge(primary.id);
        setChallengeId(challenge.challengeId);
      } else {
        setActiveFactorId(null);
        setChallengeId(null);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoadingStatus(false);
    }
  };

  useEffect(() => {
    void loadMfaState();
    return () => {
      // Clear sensitive enrollment state from memory when unmounting.
      setEnrollment(null);
      setCode('');
    };
  }, []);

  if (!mfaPending) return null;

  const startEnrollment = async () => {
    if (!authService.enrollMfa || !authService.createMfaChallenge) return;
    setBusy(true);
    setError(null);
    setCode('');
    try {
      const enrolled = await authService.enrollMfa('Primary Authenticator');
      const challenge = await authService.createMfaChallenge(enrolled.factorId);
      setEnrollment(enrolled);
      setActiveFactorId(enrolled.factorId);
      setChallengeId(challenge.challengeId);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const cancelEnrollment = async () => {
    if (!enrollment || !authService.cancelMfaFactor) return;
    setBusy(true);
    setError(null);
    try {
      await authService.cancelMfaFactor(enrollment.factorId);
      setEnrollment(null);
      setActiveFactorId(null);
      setChallengeId(null);
      setCode('');
      await loadMfaState();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const refreshChallenge = async () => {
    if (!activeFactorId || !authService.createMfaChallenge) return;
    setBusy(true);
    setError(null);
    try {
      const next = await authService.createMfaChallenge(activeFactorId);
      setChallengeId(next.challengeId);
      setCode('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const submitVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeFactorId || !challengeId || !authService.verifyMfa) return;
    const cleaned = code.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleaned)) {
      setError(new Error('Enter the 6-digit verification code from your authenticator app.'));
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const elevated = await authService.verifyMfa({
        factorId: activeFactorId,
        challengeId,
        code: cleaned,
      });
      setEnrollment(null);
      setCode('');
      const outcome = applyServerSession(elevated);
      if (outcome === 'authenticated') {
        onElevated();
      }
    } catch (err) {
      setError(err);
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  const submitRecoveryRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authService.requestMfaRecovery) return;
    setRecoveryBusy(true);
    setError(null);
    try {
      const ticket = await authService.requestMfaRecovery(recoveryReason.trim());
      setRecoveryTicket(ticket);
      setRecoveryReason('');
    } catch (err) {
      setError(err);
    } finally {
      setRecoveryBusy(false);
    }
  };

  if (loadingStatus) {
    return <LoadingState label="Checking authenticator status…" />;
  }

  return (
    <div className={styles.form}>
      <div className={styles.demoNote} role="status">
        <Icon name="shield" size={18} />
        <p>
          <strong>Authenticator verification required.</strong> Signed in at AAL1 as{' '}
          <strong>{mfaPending.user.name}</strong> ({mfaPending.user.email}). Complete two-factor verification (AAL2) to
          access the dashboard.
        </p>
      </div>

      {/* Case A: User has an existing verified TOTP factor */}
      {status?.hasVerifiedFactor && !showRecovery && (
        <form className={styles.form} onSubmit={submitVerification}>
          <p className={styles.subtitle}>
            Enter the 6-digit code from <strong>{status.verifiedFactors[0]?.friendlyName ?? 'your authenticator app'}</strong>.
          </p>
          <TextField
            label="6-digit authenticator code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            pattern="\d{6}"
            placeholder="000000"
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
          />
          {error != null && (
            <p className={styles.error} role="alert">
              {errorMessage(error)}
            </p>
          )}
          <Button type="submit" look="app" size="lg" block loading={busy} disabled={!challengeId || code.length !== 6}>
            Verify &amp; continue
          </Button>
          <div className={styles.linkRow}>
            <button type="button" className={styles.textLink} onClick={() => void refreshChallenge()} disabled={busy}>
              Request new challenge
            </button>
            <button
              type="button"
              className={styles.textLink}
              onClick={() => {
                setShowRecovery(true);
                setError(null);
              }}
            >
              Lost authenticator?
            </button>
          </div>
        </form>
      )}

      {/* Case B: No verified factor yet — mandatory TOTP enrollment */}
      {!status?.hasVerifiedFactor && !enrollment && !showRecovery && (
        <div className={styles.actionsStack}>
          <p className={styles.subtitle}>
            Mandatory two-factor authentication protects every wedding account. Set up any standard TOTP authenticator
            app (such as 1Password, Authy, Google Authenticator, or Apple Passwords).
          </p>
          {error != null && (
            <p className={styles.error} role="alert">
              {errorMessage(error)}
            </p>
          )}
          <Button type="button" look="app" size="lg" block loading={busy} onClick={() => void startEnrollment()}>
            Set up authenticator app
          </Button>
        </div>
      )}

      {/* Active Enrollment QR + Manual Key + Verification */}
      {enrollment && !showRecovery && (
        <form className={styles.form} onSubmit={submitVerification}>
          <div className={styles.qrWrap}>
            <img
              src={qrCodeImageSrc(enrollment.qrCodeSvg)}
              alt="Scan this QR code with your TOTP authenticator app"
              className={styles.qrImage}
            />
            <p className={styles.subtitle}>Scan this QR code with your authenticator app, or enter the setup key below.</p>
          </div>

          <div className={styles.manualKeyBox}>
            <span className={styles.manualKeyLabel}>Manual setup key</span>
            <div className={styles.manualKeyRow}>
              <code className={styles.manualKeyCode} aria-label="Authenticator manual setup key">
                {enrollment.secret}
              </code>
              <button
                type="button"
                className={styles.textLink}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(enrollment.secret);
                    setCopiedSecret(true);
                    setTimeout(() => setCopiedSecret(false), 2500);
                  } catch {
                    setCopiedSecret(false);
                  }
                }}
              >
                {copiedSecret ? 'Copied' : 'Copy key'}
              </button>
            </div>
          </div>

          <TextField
            label="Enter the 6-digit code to finish setup"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            pattern="\d{6}"
            placeholder="000000"
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
          />

          {error != null && (
            <p className={styles.error} role="alert">
              {errorMessage(error)}
            </p>
          )}

          <div className={styles.actionsStack}>
            <Button type="submit" look="app" size="lg" block loading={busy} disabled={!challengeId || code.length !== 6}>
              Complete MFA setup
            </Button>
            <div className={styles.linkRow}>
              <button type="button" className={styles.textLink} onClick={() => void refreshChallenge()} disabled={busy}>
                Refresh challenge
              </button>
              <button type="button" className={styles.textLink} onClick={() => void cancelEnrollment()} disabled={busy}>
                Cancel enrollment
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Auditable MFA Recovery Request (zero email-only bypass) */}
      {showRecovery && (
        <div className={styles.actionsStack}>
          {recoveryTicket ? (
            <div className={styles.successNote} role="status">
              <Icon name="check" size={18} />
              <div>
                <p>
                  <strong>Recovery request logged</strong> (Ticket: <code>{recoveryTicket.ticketId}</code>).
                </p>
                <p>{recoveryTicket.instructions}</p>
              </div>
            </div>
          ) : (
            <form className={styles.form} onSubmit={submitRecoveryRequest}>
              <p className={styles.subtitle}>
                Lost access to your authenticator device? Submit an audited recovery request. Email-only MFA bypasses are
                disabled; Eva Coding Studio verifies your identity out-of-band before resetting your factor and revoking
                active sessions.
              </p>
              <TextField
                label="Reason for recovery request"
                type="text"
                required
                minLength={5}
                maxLength={400}
                placeholder="e.g. Replaced phone and lost authenticator backup"
                value={recoveryReason}
                onChange={(e) => setRecoveryReason(e.target.value)}
              />
              {error != null && (
                <p className={styles.error} role="alert">
                  {errorMessage(error)}
                </p>
              )}
              <Button type="submit" look="app" size="lg" block loading={recoveryBusy}>
                Submit MFA recovery request
              </Button>
            </form>
          )}
          <button
            type="button"
            className={styles.textLink}
            onClick={() => {
              setShowRecovery(false);
              setError(null);
            }}
          >
            ← Return to verification code
          </button>
        </div>
      )}

      <Button
        type="button"
        variant="ghost"
        look="app"
        size="md"
        block
        loading={signingOut}
        onClick={async () => {
          setSigningOut(true);
          try {
            setEnrollment(null);
            await signOut();
          } finally {
            setSigningOut(false);
          }
        }}
      >
        Sign out
      </Button>
    </div>
  );
}

function ProductionLoginForm({ onSignedIn }: { onSignedIn: () => void }) {
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  return (
    <>
      <div className={styles.demoNote} role="note">
        <Icon name="shield" size={18} />
        <p>
          <strong>Protected dashboard.</strong> Sign in with your verified team account. Authenticator-based two-factor
          verification (AAL2) is mandatory for all dashboard roles.
        </p>
      </div>

      <form
        className={styles.form}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const outcome = await signIn({ email: email.trim(), password });
            setPassword('');
            if (outcome === 'authenticated') {
              onSignedIn();
            }
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <TextField label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <TextField label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        {error != null && (
          <p className={styles.error} role="alert">
            {errorMessage(error)}
          </p>
        )}
        <Button type="submit" look="app" size="lg" block loading={busy}>
          Sign in
        </Button>
        <div className={styles.linkRow}>
          <Link to="/dashboard/forgot-password" className={styles.textLink}>
            Forgot your password?
          </Link>
        </div>
      </form>
    </>
  );
}

/**
 * Dashboard sign-in.
 * - In explicit `--mode demo` builds, renders the demo role picker via `@/demo/runtime`.
 * - In development/production API builds, renders server-backed sign-in and mandatory
 *   TOTP MFA enrollment & verification (AAL1 → AAL2).
 */
export default function LoginPage() {
  const w = useOptionalWedding();
  const { session, mfaPending, loading } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const returnPath = resolveSafeReturnPath(searchParams.get('returnTo'));

  useDocumentTitle('Sign in · Wedding dashboard');

  if (loading && !appConfig.demoMode) {
    return (
      <main id="main" className={styles.page}>
        <div className={styles.card}>
          <LoadingState label="Checking your session…" />
        </div>
      </main>
    );
  }

  if (session) return <Navigate to={returnPath} replace />;

  return (
    <main id="main" className={styles.page}>
      <div className={styles.card}>
        <Monogram size={60} />
        <h1 className={styles.title}>{w ? coupleNames(w.couple) : 'Wedding Portal'}</h1>
        <p className={styles.subtitle}>Wedding dashboard</p>

        {appConfig.demoMode && DemoLogin ? (
          <DemoLogin onSignedIn={() => navigate('/dashboard')} />
        ) : mfaPending ? (
          <MfaGatePanel onElevated={() => navigate(returnPath, { replace: true })} />
        ) : (
          <ProductionLoginForm onSignedIn={() => navigate(returnPath, { replace: true })} />
        )}

        <a href="/" className={styles.back}>
          ← Back to the guest website
        </a>
      </div>
    </main>
  );
}
