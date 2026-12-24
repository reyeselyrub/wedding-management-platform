import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Monogram } from '@/components/ornaments/Monogram';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { authService } from '@/services';
import { errorMessage } from '@/services/errors';
import styles from './LoginPage.module.css';

export default function ForgotPasswordPage() {
  useDocumentTitle('Reset password · Wedding dashboard');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  return (
    <main id="main" className={styles.page}>
      <div className={styles.card}>
        <Monogram size={60} />
        <h1 className={styles.title}>Password Recovery</h1>
        <p className={styles.subtitle}>Wedding dashboard</p>

        {submittedMessage ? (
          <div className={styles.form}>
            <div className={styles.successNote} role="status">
              <Icon name="check" size={18} />
              <p>{submittedMessage}</p>
            </div>
            <p className={styles.subtitle}>
              Authenticator verification (AAL2) remains required when you sign in with your new password.
            </p>
          </div>
        ) : (
          <form
            className={styles.form}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!authService.requestPasswordRecovery) return;
              setBusy(true);
              setError(null);
              try {
                const res = await authService.requestPasswordRecovery(email.trim());
                setSubmittedMessage(res.message);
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
                Enter the email address for your team account. Resetting your password revokes existing sessions and does
                not bypass two-factor authentication.
              </p>
            </div>
            <TextField
              label="Email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            {error != null && (
              <p className={styles.error} role="alert">
                {errorMessage(error)}
              </p>
            )}
            <Button type="submit" look="app" size="lg" block loading={busy}>
              Send recovery link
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
