import { Fragment, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { Badge } from '@/components/ui/StatusBadge';
import { appConfig } from '@/config/app.config';
import { isDemoRuntime } from '@/demo/runtime';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useOptionalWedding } from '@/context/WeddingContext';
import { ALL_PERMISSIONS, PERMISSION_LABELS, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_PERMISSIONS } from '@/domain/permissions';
import { useAsync } from '@/hooks/useAsync';
import { authService } from '@/services';
import { errorMessage } from '@/services/errors';
import type { Role, TeamOverview } from '@/types';
import { formatDateTime } from '@/utils/format';
import { PermissionNotice } from '../components/Can';
import { DataTable } from '../components/DataTable';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import styles from '../dashboard.module.css';
import s from './TeamPage.module.css';

const ROLES = Object.keys(ROLE_LABELS) as Role[];
const ASSIGNABLE_ROLES: Exclude<Role, 'owner'>[] = ['partner', 'planner', 'coordinator', 'viewer'];

export default function TeamPage() {
  const w = useOptionalWedding();
  const { can, session } = useAuth();
  const toast = useToast();
  const isApiTeam = !(isDemoRuntime && appConfig.demoMode) && !!authService.listTeamOverview;

  const state = useAsync<TeamOverview>(async () => {
    if (isApiTeam && authService.listTeamOverview) {
      return authService.listTeamOverview();
    }
    const members = await authService.listTeam();
    return { weddingId: 'demo', members, invitations: [] };
  }, [session?.activeWeddingId ?? 'default']);

  const [saving, setSaving] = useState<string | null>(null);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Exclude<Role, 'owner'>>('planner');
  const [inviting, setInviting] = useState(false);

  const canManage = can('users.manage');
  const timeZone = w?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';

  const changeRole = async (userId: string, role: Role) => {
    setSaving(userId);
    try {
      const user = await authService.updateTeamMemberRole(userId, role);
      toast(`${user.name} is now ${ROLE_LABELS[role]}`);
      await state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
      await state.reload();
    } finally {
      setSaving(null);
    }
  };

  const removeMember = async (userId: string, name: string) => {
    if (!authService.removeTeamMember) return;
    setSaving(userId);
    try {
      await authService.removeTeamMember(userId);
      toast(`Removed ${name} from this wedding`);
      await state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSaving(null);
    }
  };

  const submitInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authService.inviteTeamMember) return;
    setInviting(true);
    try {
      const inv = await authService.inviteTeamMember({
        name: inviteName.trim(),
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      toast(`Invitation sent to ${inv.email} as ${ROLE_LABELS[inv.role]}`);
      setInviteName('');
      setInviteEmail('');
      setInviteRole('planner');
      await state.reload();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setInviting(false);
    }
  };

  const handleResend = async (invitationId: string, email: string) => {
    if (!authService.resendTeamInvitation) return;
    setSaving(invitationId);
    try {
      await authService.resendTeamInvitation(invitationId);
      toast(`Resent invitation to ${email}`);
      await state.reload();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(null);
    }
  };

  const handleRevoke = async (invitationId: string, email: string) => {
    if (!authService.revokeTeamInvitation) return;
    setSaving(invitationId);
    try {
      await authService.revokeTeamInvitation(invitationId);
      toast(`Revoked pending invitation for ${email}`);
      await state.reload();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className={styles.page}>
      <PageHeader title="Team & roles" intro="Invite the people helping you plan and decide what each of them can do." />
      {!canManage && <PermissionNotice permission="users.manage" />}

      {isApiTeam && canManage && (
        <section className={styles.card} aria-labelledby="invite-team-title">
          <div className={styles.cardHeader}>
            <h2 id="invite-team-title" className={styles.cardTitle}>
              Invite team member
            </h2>
          </div>
          <form className={s.inviteForm} onSubmit={submitInvite}>
            <TextField
              label="Full name"
              type="text"
              required
              placeholder="e.g. Camille Laurent"
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
            />
            <TextField
              label="Email address"
              type="email"
              required
              placeholder="planner@example.test"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
            />
            <div className={s.fieldGroup}>
              <label htmlFor="invite-role-select" className={s.fieldLabel}>
                Role
              </label>
              <select
                id="invite-role-select"
                className={styles.select}
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as Exclude<Role, 'owner'>)}
              >
                {ASSIGNABLE_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" look="app" size="md" loading={inviting}>
              Send invitation
            </Button>
          </form>
          <p className={styles.muted}>
            Invited members receive an expiring link to verify their email, set their own password (or sign in with an
            existing account), and complete mandatory authenticator MFA.
          </p>
        </section>
      )}

      <section className={styles.card} aria-labelledby="team-title">
        <div className={styles.cardHeader}>
          <h2 id="team-title" className={styles.cardTitle}>
            Team members
          </h2>
        </div>
        <AsyncBoundary state={state} reload={state.reload} label="Loading team…">
          {({ members }) => (
            <DataTable
              caption="Team members"
              rows={members}
              getRowId={(u) => u.id}
              initialSort={{ key: 'role', dir: 'asc' }}
              columns={[
                {
                  key: 'name',
                  header: 'Name',
                  rowHeader: true,
                  sortValue: (u) => u.name,
                  render: (u) => (
                    <span>
                      <span className={styles.cellPrimary}>
                        {u.name}
                        {u.id === session?.user.id ? ' (you)' : ''}
                      </span>
                      <span className={styles.cellSub}>{u.email}</span>
                    </span>
                  ),
                },
                {
                  key: 'role',
                  header: 'Role',
                  sortValue: (u) => ROLES.indexOf(u.role),
                  render: (u) => {
                    const editable =
                      canManage &&
                      u.id !== session?.user.id &&
                      !(isApiTeam && u.role === 'owner' && session?.user.role !== 'owner');
                    return editable ? (
                      <select
                        className={styles.select}
                        value={u.role}
                        disabled={saving === u.id}
                        aria-label={`Role for ${u.name}`}
                        onChange={(e) => void changeRole(u.id, e.target.value as Role)}
                      >
                        {(isApiTeam ? (u.role === 'owner' ? ROLES : ASSIGNABLE_ROLES) : ROLES).map((r) => (
                          <option
                            key={r}
                            value={r}
                            disabled={r === 'owner' && (isApiTeam || session?.user.role !== 'owner')}
                          >
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      ROLE_LABELS[u.role]
                    );
                  },
                },
                {
                  key: 'status',
                  header: 'Status',
                  render: (u) =>
                    u.status === 'active' ? (
                      <Badge label="Active" tone="success" icon="check" />
                    ) : (
                      <Badge label="Invited" tone="info" icon="mail" />
                    ),
                },
                {
                  key: 'last',
                  header: 'Last active',
                  sortValue: (u) => u.lastActiveAt ?? '',
                  render: (u) =>
                    u.lastActiveAt ? formatDateTime(u.lastActiveAt, timeZone) : <span className={styles.muted}>Never</span>,
                },
                ...(isApiTeam && canManage
                  ? [
                      {
                        key: 'actions',
                        header: 'Actions',
                        render: (u: (typeof members)[number]) =>
                          u.id !== session?.user.id && (u.role !== 'owner' || session?.user.role === 'owner') ? (
                            <button
                              type="button"
                              className={`${s.actionBtn} ${s.dangerBtn}`}
                              disabled={saving === u.id}
                              onClick={() => void removeMember(u.id, u.name)}
                            >
                              Remove access
                            </button>
                          ) : (
                            <span className={styles.muted}>—</span>
                          ),
                      },
                    ]
                  : []),
              ]}
            />
          )}
        </AsyncBoundary>
        {isDemoRuntime && appConfig.demoMode && (
          <p className={styles.muted}>Inviting new team members by email arrives with the real backend.</p>
        )}
      </section>

      {isApiTeam && state.status === 'success' && state.data.invitations.length > 0 && (
        <section className={styles.card} aria-labelledby="pending-invites-title">
          <div className={styles.cardHeader}>
            <h2 id="pending-invites-title" className={styles.cardTitle}>
              Pending invitations
            </h2>
          </div>
          <DataTable
            caption="Pending team invitations"
            rows={state.data.invitations}
            getRowId={(inv) => inv.id}
            columns={[
              {
                key: 'name',
                header: 'Invitee',
                rowHeader: true,
                render: (inv) => (
                  <span>
                    <span className={styles.cellPrimary}>{inv.name}</span>
                    <span className={styles.cellSub}>{inv.email}</span>
                  </span>
                ),
              },
              { key: 'role', header: 'Role', render: (inv) => ROLE_LABELS[inv.role] },
              {
                key: 'expires',
                header: 'Expires',
                render: (inv) => formatDateTime(inv.expiresAt, timeZone),
              },
              ...(canManage
                ? [
                    {
                      key: 'actions',
                      header: 'Actions',
                      render: (inv: (typeof state.data.invitations)[number]) => (
                        <div className={s.rowActions}>
                          <button
                            type="button"
                            className={s.actionBtn}
                            disabled={saving === inv.id}
                            onClick={() => void handleResend(inv.id, inv.email)}
                          >
                            Resend
                          </button>
                          <button
                            type="button"
                            className={`${s.actionBtn} ${s.dangerBtn}`}
                            disabled={saving === inv.id}
                            onClick={() => void handleRevoke(inv.id, inv.email)}
                          >
                            Revoke
                          </button>
                        </div>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </section>
      )}

      <section className={styles.card} aria-labelledby="matrix-title">
        <div className={styles.cardHeader}>
          <h2 id="matrix-title" className={styles.cardTitle}>
            What each role can do
          </h2>
        </div>
        <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Role permissions">
          <table className={`${styles.table} ${s.matrix}`}>
            <caption className="visually-hidden">Permissions granted to each role</caption>
            <thead>
              <tr>
                <th scope="col">Role</th>
                {ALL_PERMISSIONS.map((p) => (
                  <th key={p} scope="col" className={s.permHead}>
                    {PERMISSION_LABELS[p]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROLES.map((r) => (
                <Fragment key={r}>
                  <tr>
                    <th scope="row">
                      <span className={styles.cellPrimary}>{ROLE_LABELS[r]}</span>
                      <span className={styles.cellSub}>{ROLE_DESCRIPTIONS[r]}</span>
                    </th>
                    {ALL_PERMISSIONS.map((p) => {
                      const has = ROLE_PERMISSIONS[r].includes(p);
                      return (
                        <td key={p} className={s.cell} data-has={has || undefined}>
                          {has ? <Icon name="check" size={16} strokeWidth={2.2} /> : <span aria-hidden="true">·</span>}
                          <span className="visually-hidden">{has ? 'Allowed' : 'Not allowed'}</span>
                        </td>
                      );
                    })}
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        <p className={styles.muted}>Every role can view the dashboard. Viewers have read-only access.</p>
        <div className={styles.notice} role="note">
          <Icon name="shield" size={18} />
          <p>
            {isDemoRuntime && appConfig.demoMode
              ? 'Hiding buttons in the browser is a convenience, not security. In this demo the mock services re-check each permission; in production the server enforces them on every request with authenticated sessions, MFA, and an audit log.'
              : 'Hiding buttons in the browser is a convenience, not security. The server enforces every permission on every request with authenticated sessions, MFA, and an audit log.'}
          </p>
        </div>
      </section>
    </div>
  );
}
