import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Monogram } from '@/components/ornaments/Monogram';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { appConfig } from '@/config/app.config';
import { isDemoRuntime } from '@/demo/runtime';
import { useAuth } from '@/context/AuthContext';
import { useOptionalWedding, useWeddingActions } from '@/context/WeddingContext';
import { ROLE_LABELS } from '@/domain/permissions';
import { useNow } from '@/hooks/useNow';
import { computeCountdown } from '@/utils/countdown';
import { coupleNames, formatDate } from '@/utils/format';
import { NAV_GROUPS } from './navigation';
import styles from './dashboard.module.css';

function SideNav({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav aria-label="Dashboard">
      {NAV_GROUPS.map((group) => (
        <div key={group.label || 'main'} className={styles.navGroup}>
          {group.label && <p className={styles.navLabel}>{group.label}</p>}
          <ul role="list">
            {group.items.map((item) => (
              <li key={item.to}>
                <NavLink to={item.to} end={item.end} className={({ isActive }) => (isActive ? `${styles.navLink} ${styles.navActive}` : styles.navLink)} onClick={onNavigate}>
                  <Icon name={item.icon} size={18} />
                  <span>{item.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function DashboardLayout() {
  const w = useOptionalWedding();
  const { refresh: refreshWedding, setPreview } = useWeddingActions();
  const { session, signOut, selectActiveWedding } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [switchingWedding, setSwitchingWedding] = useState(false);
  const [bannerHidden, setBannerHidden] = useState(() =>
    isDemoRuntime && appConfig.demoMode ? sessionStorage.getItem('ai:demo-banner') === 'hidden' : true,
  );
  const now = useNow(60_000);
  const countdown = w ? computeCountdown(w.ceremony.start, now, w.timeZone) : null;

  useEffect(() => {
    document.getElementById('dashboard-main')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    if (!session) return;
    if (session.kind === 'server' && session.aal === 'aal2') {
      void refreshWedding();
    }
  }, [session?.kind, session?.aal, session?.user.id, session?.activeWeddingId, refreshWedding]);

  if (!session) return null;

  const memberships = session.memberships ?? [];
  const activeMembership = memberships.find((m) => m.weddingId === session.activeWeddingId) ?? memberships[0] ?? null;
  const brandTitle = w ? coupleNames(w.couple) : (activeMembership?.weddingTitle ?? 'Wedding Portal');

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <Link to="/dashboard" className={styles.brand}>
          <Monogram size={34} />
          <span>
            <strong>{brandTitle}</strong>
            <small>Wedding dashboard</small>
          </span>
        </Link>
        <SideNav />
        <div className={styles.sidebarFoot}>
          <a href="/" target="_blank" rel="noopener noreferrer" className={styles.navLink}>
            <Icon name="external" size={18} />
            <span>View guest website</span>
          </a>
        </div>
      </aside>

      <div className={styles.content}>
        <header className={styles.topbar}>
          <button type="button" className={styles.menuButton} onClick={() => setMenuOpen(true)} aria-haspopup="dialog">
            <Icon name="menu" size={22} />
            <span className="visually-hidden">Open navigation</span>
          </button>

          {w && countdown ? (
            <div className={styles.countdownChip}>
              <Icon name="calendar" size={16} />
              <span>
                {formatDate(w.ceremony.start, w.timeZone)} ·{' '}
                {countdown.phase === 'upcoming'
                  ? `${countdown.parts.days} days to go`
                  : countdown.phase === 'today'
                    ? 'Today!'
                    : 'Married'}
              </span>
            </div>
          ) : (
            <div className={styles.countdownChip}>
              <Icon name="shield" size={16} />
              <span>{activeMembership ? `${activeMembership.weddingTitle} · AAL2 verified` : 'AAL2 verified session'}</span>
            </div>
          )}

          <div className={styles.user}>
            {memberships.length > 1 && (
              <select
                className={styles.select}
                aria-label="Active wedding"
                value={session.activeWeddingId ?? memberships[0]?.weddingId ?? ''}
                disabled={switchingWedding}
                onChange={async (e) => {
                  setSwitchingWedding(true);
                  try {
                    await selectActiveWedding(e.target.value);
                  } finally {
                    setSwitchingWedding(false);
                  }
                }}
              >
                {memberships.map((m) => (
                  <option key={m.weddingId} value={m.weddingId}>
                    {m.weddingTitle} ({ROLE_LABELS[m.role]})
                  </option>
                ))}
              </select>
            )}
            {isDemoRuntime && appConfig.demoMode && session.kind === 'demo' && (
              <span className={styles.demoPill} title="This session is local and not authenticated">
                Demo session
              </span>
            )}
            <span className={styles.userName}>
              <strong>{session.user.name}</strong>
              <small>{ROLE_LABELS[session.user.role]}</small>
            </span>
            <button
              type="button"
              className={styles.iconButton}
              onClick={async () => {
                setPreview(null);
                await signOut();
                void refreshWedding();
                navigate('/dashboard/login');
              }}
              aria-label="Sign out"
              title="Sign out"
            >
              <Icon name="logout" size={18} />
            </button>
          </div>
        </header>

        {__IS_DEMO_BUILD__ && isDemoRuntime && appConfig.demoMode && !bannerHidden && (
          <div className={styles.banner} role="note">
            <Icon name="info" size={18} />
            <p>
              <strong>Portfolio demo.</strong> Sign-in, email delivery, and storage are simulated locally in this browser — nothing leaves your device. For the full Cloudflare Worker + PostgreSQL + MFA backend, see PORTFOLIO_DEMO_GUIDE.md.
            </p>
            <button
              type="button"
              onClick={() => {
                sessionStorage.setItem('ai:demo-banner', 'hidden');
                setBannerHidden(true);
              }}
              aria-label="Dismiss demo notice"
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        )}

        <main id="dashboard-main" tabIndex={-1} className={styles.main}>
          <Outlet />
        </main>
      </div>

      <Dialog open={menuOpen} onClose={() => setMenuOpen(false)} title="Menu" variant="drawer">
        <SideNav onNavigate={() => setMenuOpen(false)} />
      </Dialog>
    </div>
  );
}
