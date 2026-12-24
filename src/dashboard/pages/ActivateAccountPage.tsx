import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Monogram } from '@/components/ornaments/Monogram';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { LoadingState } from '@/components/ui/States';
import { useAuth } from '@/context/AuthContext';
import { ROLE_LABELS } from '@/domain/permissions';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { authService } from '@/services';
import { errorMessage } from '@/services/errors';
import type { InvitationPreview } from '@/types';
import styles from './LoginPage.module.css';

/**
 * Scanner-safe Account Activation & Team Invitation Acceptance page (`/dashboard/activate`).
 *
 * Security invariants:
 * - Opening this URL via GET NEVER consumes the invitation or email verification token.
 * - Captures `invite` and `token_hash` in memory and immediately scrubs them from the URL bar
 *   via `window.history.replaceState` so tokens do not linger in browser history/referrers.
 * - New users verify email + choose their own 12+ character password + explicitly accept the
 *   invitation, then immediately enter mandatory TOTP MFA enrollment.
 * - Existing users must authenticate with their matching account (AAL2) and explicitly accept.
 */
export default function ActivateAccountPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { session, applyServerSession, refreshSession } = useAuth();
  useDocumentTitle('Accept invitation · Wedding dashboard');

  const [inviteToken] = useState(() => searchParams.get('invite')?.trim() ?? '');
  const [tokenHash] = useState(() => searchParams.get('token_hash')?.trim() ?? '');
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    // Scrub one-time tokens from URL bar after capturing in React state.
    if (window.location.search) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    if (!inviteToken || !authService.inspectInvitation) {
      setPreview({ status: 'not_found', valid: false });
      setLoading(false);
      return;
    }

    let active = true;
    authService
      .inspectInvitation(inviteToken)
      .then((res) => {
        if (!active) return;
        setPreview(res);
        if (res.valid && res.inviteeName) {
          setFullName(res.inviteeName);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [inviteToken]);

  const handleNewUserActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authService.activateAccount) return;
    if (password !== confirmPassword) {
      setError(new Error('Passwords do not match.'));
      return;
    }
    if (!accepted) {
      setError(new Error('Please confirm that you accept this wedding invitation.'));
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const nextSession = await authService.activateAccount({
        inviteToken,
        tokenHash,
        fullName: fullName.trim(),
        password,
      });
      setPassword('');
      setConfirmPassword('');
      applyServerSession(nextSession);
      navigate('/dashboard/login', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleExistingUserAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authService.acceptExistingInvitation) return;
    if (!accepted) {
      setError(new Error('Please confirm that you accept this wedding invitation.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authService.acceptExistingInvitation(inviteToken);
      await refreshSession();
      navigate('/dashboard/team', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main id="main" className={styles.page}>
      <div className={styles.card}>
        <Monogram size={60} />
        <h1 className={styles.title}>Account Invitation</h1>
        <p className={styles.subtitle}>Wedding dashboard</p>

        {loading ? (
          <LoadingState label="Reviewing your invitation…" />
        ) : !preview || !preview.valid ? (
          <div className={styles.form}>
            <div className={styles.demoNote} role="alert">
              <Icon name="shield" size={18} />
              <p>
                {preview?.status === 'accepted'
                  ? 'This invitation has already been accepted. Sign in with your account to continue.'
                  : preview?.status === 'revoked'
                    ? 'This invitation has been revoked. Contact the wedding owner if you still need access.'
                    : preview?.status === 'expired'
                      ? 'This invitation link has expired. Ask the wedding owner to resend your invitation.'
                      : 'This invitation link is invalid or could not be found.'}
              </p>
            </div>
            <Link to="/dashboard/login" className={styles.back}>
              Go to sign in →
            </Link>
          </div>
        ) : (
          <div className={styles.form}>
            <div className={styles.metaList}>
              <div>
                <strong>Wedding:</strong> {preview.weddingTitle}
              </div>
              <div>
                <strong>Assigned role:</strong> {ROLE_LABELS[preview.role]}
              </div>
              <div>
                <strong>Invited email:</strong> {preview.maskedEmail}
              </div>
            </div>

            {preview.existingAccount ? (
              session ? (
                <form className={styles.form} onSubmit={handleExistingUserAccept}>
                  <p className={styles.subtitle}>
                    Signed in as <strong>{session.user.email}</strong>. Accepting adds this wedding to your dashboard
                    without altering your existing wedding memberships.
                  </p>
                  <label className={styles.checkboxRow}>
                    <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} required />
                    <span>
                      I accept the <strong>{ROLE_LABELS[preview.role]}</strong> invitation for{' '}
                      <strong>{preview.weddingTitle}</strong>.
                    </span>
                  </label>
                  {error != null && (
                    <p className={styles.error} role="alert">
                      {errorMessage(error)}
                    </p>
                  )}
                  <Button type="submit" look="app" size="lg" block loading={busy}>
                    Accept invitation
                  </Button>
                </form>
              ) : (
                <div className={styles.actionsStack}>
                  <p className={styles.subtitle}>
                    An account already exists for <strong>{preview.maskedEmail}</strong>. Sign in with your existing
                    account and authenticator app, then return to this invitation to accept.
                  </p>
                  <Button
                    type="button"
                    look="app"
                    size="lg"
                    block
                    onClick={() =>
                      navigate(`/dashboard/login?returnTo=${encodeURIComponent(`/dashboard/activate?invite=${inviteToken}`)}`)
                    }
                  >
                    Sign in to accept invitation
                  </Button>
                </div>
              )
            ) : !tokenHash ? (
              <div className={styles.demoNote} role="alert">
                <Icon name="shield" size={18} />
                <p>
                  This activation link is missing its email verification token. Open the complete link from your
                  invitation email or ask for a fresh invitation.
                </p>
              </div>
            ) : (
              <form className={styles.form} onSubmit={handleNewUserActivate}>
                <p className={styles.subtitle}>
                  Create your password to verify your email and activate your account. You will set up an authenticator
                  app in the next step.
                </p>
                <TextField
                  label="Full name"
                  type="text"
                  autoComplete="name"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
                <TextField
                  label="Create password (12+ characters, upper, lower & number)"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <TextField
                  label="Confirm password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
                <label className={styles.checkboxRow}>
                  <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} required />
                  <span>
                    I verify my email identity and accept the <strong>{ROLE_LABELS[preview.role]}</strong> invitation
                    for <strong>{preview.weddingTitle}</strong>.
                  </span>
                </label>
                {error != null && (
                  <p className={styles.error} role="alert">
                    {errorMessage(error)}
                  </p>
                )}
                <Button type="submit" look="app" size="lg" block loading={busy}>
                  Verify email &amp; activate account
                </Button>
              </form>
            )}
          </div>
        )}

        <Link to="/dashboard/login" className={styles.back}>
          ← Back to sign in
        </Link>
      </div>
    </main>
  );
}
