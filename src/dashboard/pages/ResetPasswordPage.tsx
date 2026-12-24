import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Monogram } from '@/components/ornaments/Monogram';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { authService } from '@/services';
import { errorMessage } from '@/services/errors';
import styles from './LoginPage.module.css';

export default function ResetPasswordPage() {
  useDocumentTitle('Choose new password · Wedding dashboard');
  const [searchParams] = useSearchParams();
  const [tokenHash] = useState(() => searchParams.get('token_hash')?.trim() ?? '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    // Scrub one-time recovery token from URL bar after capturing in memory.
    if (window.location.search) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  return (
    <main id="main" className={styles.page}>
      <div className={styles.card}>
        <Monogram size={60} />
        <h1 className={styles.title}>New Password</h1>
        <p className={styles.subtitle}>Wedding dashboard</p>

        {doneMessage ? (
          <div className={styles.form}>
            <div className={styles.successNote} role="status">
              <Icon name="check" size={18} />
              <p>{doneMessage}</p>
            </div>
            <Link to="/dashboard/login" className={styles.back}>
              Sign in with your new password →
            </Link>
          </div>
        ) : !tokenHash ? (
          <div className={styles.form}>
            <div className={styles.demoNote} role="alert">
              <Icon name="shield" size={18} />
              <p>This password recovery link is missing or expired. Request a new recovery link to continue.</p>
            </div>
            <Link to="/dashboard/forgot-password" className={styles.back}>
              Request a new recovery link →
            </Link>
          </div>
        ) : (
          <form
            className={styles.form}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!authService.confirmPasswordRecovery) return;
              if (newPassword !== confirmPassword) {
                setError(new Error('Passwords do not match.'));
                return;
              }
              setBusy(true);
              setError(null);
              try {
                const res = await authService.confirmPasswordRecovery({ tokenHash, newPassword });
                setNewPassword('');
                setConfirmPassword('');
                setDoneMessage(res.message);
              } catch (err) {
                setError(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className={styles.demoNote} role="note">
              <Icon name="shield" size={18} />
              <p>
                Choose a strong password (at least 12 characters with upper, lower, and a number). Updating your password
                signs out all existing sessions; authenticator verification remains required on sign-in.
              </p>
            </div>
            <TextField
              label="New password"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <TextField
              label="Confirm new password"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
            {error != null && (
              <p className={styles.error} role="alert">
                {errorMessage(error)}
              </p>
            )}
            <Button type="submit" look="app" size="lg" block loading={busy}>
              Update password
            </Button>
          </form>
        )}

        <Link to="/dashboard/login" className={styles.back}>
          ← Back to sign in
        </Link>
      </div>
    </main>
  );
}
