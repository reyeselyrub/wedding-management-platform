import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ChoiceGroup } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { useAuth } from '@/context/AuthContext';
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from '@/domain/permissions';
import { errorMessage } from '@/services/errors';
import type { Role } from '@/types';
import styles from '../pages/LoginPage.module.css';

const ROLES: Role[] = ['owner', 'partner', 'planner', 'coordinator', 'viewer'];

/**
 * DEMO ONLY role-picker sign-in form.
 * Included exclusively in explicit `--mode demo` builds via `@/demo/runtime`
 * and excluded from production/development API bundles at build time.
 */
export function DemoLoginForm({ onSignedIn }: { onSignedIn: () => void }) {
  const { signInDemo } = useAuth();
  const [role, setRole] = useState<Role>('owner');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  return (
    <>
      <div className={styles.demoNote} role="note">
        <Icon name="shield" size={18} />
        <p>
          <strong>Demo sign-in — not real authentication.</strong> Choose a role to explore what each team member would see. In production this screen will use secure server-side
          sign-in with two-factor authentication.
        </p>
      </div>

      <form
        className={styles.form}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await signInDemo(role);
            onSignedIn();
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <ChoiceGroup
          legend="Explore the dashboard as…"
          name="role"
          value={role}
          onChange={setRole}
          columns={1}
          options={ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r], description: ROLE_DESCRIPTIONS[r] }))}
        />
        {error != null && (
          <p className={styles.error} role="alert">
            {errorMessage(error)}
          </p>
        )}
        <Button type="submit" look="app" size="lg" block loading={busy}>
          Enter demo dashboard
        </Button>
      </form>
    </>
  );
}
