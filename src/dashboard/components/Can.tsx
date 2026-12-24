import type { ReactNode } from 'react';
import { Icon } from '@/components/ui/Icon';
import { useAuth } from '@/context/AuthContext';
import { PERMISSION_LABELS, ROLE_LABELS } from '@/domain/permissions';
import type { Permission } from '@/types';
import styles from '../dashboard.module.css';

/**
 * Permission-aware rendering. These guards shape the UI only; they are NOT a
 * security boundary. Every protected action is re-checked by the service
 * layer (mock today, server in Phase 2).
 */
export function Can({ permission, children, fallback = null }: { permission: Permission; children: ReactNode; fallback?: ReactNode }) {
  const { can } = useAuth();
  return <>{can(permission) ? children : fallback}</>;
}

export function PermissionNotice({ permission }: { permission: Permission }) {
  const { session } = useAuth();
  return (
    <div className={styles.permissionNotice} role="note">
      <Icon name="lock" size={18} />
      <p>
        Your role ({session ? ROLE_LABELS[session.user.role] : 'guest'}) can view this page but cannot <strong>{PERMISSION_LABELS[permission].toLowerCase()}</strong>. Ask the
        wedding owner to change your role.
      </p>
    </div>
  );
}

export function RequirePermission({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can } = useAuth();
  if (!can(permission))
    return (
      <div className={styles.page}>
        <PermissionNotice permission={permission} />
      </div>
    );
  return <>{children}</>;
}
