import { useNavigate } from 'react-router-dom';
import { ApprovedArt } from '@/components/ornaments/ApprovedArt';
import { Monogram } from '@/components/ornaments/Monogram';
import { ButtonLink } from '@/components/ui/Button';
import { Icon, type IconName } from '@/components/ui/Icon';
import { appConfig } from '@/config/app.config';
import { useWedding } from '@/context/WeddingContext';
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from '@/domain/permissions';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { demoErrorTokens, demoPersonas } from '@/services/demo';
import type { Role } from '@/types';
import { clearEnvelopeFlags } from '@/utils/envelope';
import { coupleNames, formatLongDate } from '@/utils/format';
import NotFoundPage from './NotFoundPage';
import styles from './DemoHubPage.module.css';

const REAL: Array<{ icon: IconName; text: string }> = [
  { icon: 'check', text: 'Complete guest site, RSVP flow and couple dashboard, all reading from one wedding config' },
  { icon: 'check', text: 'Shared validation used by the RSVP form and the service layer' },
  { icon: 'check', text: 'Countdown, Google Calendar link and RFC 5545 .ics file, generated from the config' },
  { icon: 'check', text: 'CSV/XLSX import with column mapping, validation and duplicate checks; CSV and Excel export' },
  { icon: 'check', text: 'Accessible components: keyboard support, focus management, reduced motion, colour-independent status' },
];
const SIMULATED: Array<{ icon: IconName; text: string }> = [
  { icon: 'info', text: 'Data lives in a mock database in this browser. Reset it any time from the Demo panel.' },
  { icon: 'info', text: 'Dashboard sign-in is a demo role picker. No passwords, and nothing is protected.' },
  { icon: 'info', text: 'Emails and invitation resends are recorded as “simulated”. Nothing is ever sent.' },
  { icon: 'info', text: 'A real Cloudflare Worker, Supabase PostgreSQL RLS, mandatory TOTP MFA, and Mailpit/Resend backend is also built in this repo (run optionally with npm run dev:full).' },
];

export default function DemoHubPage() {
  const w = useWedding();
  const navigate = useNavigate();
  useDocumentTitle('Demo guide');
  if (!appConfig.demoMode) return <NotFoundPage />;

  const open = (path: string) => {
    clearEnvelopeFlags();
    navigate(path);
  };

  return (
    <main id="main" className={styles.page}>
      <header className={styles.header}>
        <ApprovedArt name="tulipBud" className={styles.sprig} />
        <Monogram size={72} />
        <p className="eyebrow">Portfolio demo · {appConfig.studio.name}</p>
        <h1 className={styles.title}>{coupleNames(w.couple)}</h1>
        <p className={styles.lede}>
          A wedding invitation website and planning dashboard for a fictional couple marrying {formatLongDate(w.ceremony.start, w.timeZone)} in {w.location.city}. Every guest, name and email
          address in this demo is invented.
        </p>
        <div className={styles.ctaRow}>
          <ButtonLink to="/" variant="primary" icon="envelope" onClick={clearEnvelopeFlags}>
            Open the invitation
          </ButtonLink>
          <ButtonLink to="/dashboard/login" variant="secondary" icon="home">
            Couple dashboard
          </ButtonLink>
        </div>
      </header>

      <section className={styles.section} aria-labelledby="personas">
        <h2 id="personas" className={styles.h2}>
          1 · Open the invitation as a guest
        </h2>
        <p className={styles.sectionIntro}>Each guest gets a private link. These demo links use readable aliases; real links use long random tokens.</p>
        <ul className={styles.cards}>
          {demoPersonas.map((p) => (
            <li key={p.alias}>
              <button type="button" className={styles.persona} onClick={() => open(`/invite/${p.alias}`)}>
                <span className={styles.personaName}>{p.label}</span>
                <span className={styles.personaDesc}>{p.description}</span>
                <span className={styles.personaPath}>/invite/{p.alias}</span>
              </button>
            </li>
          ))}
          <li>
            <button type="button" className={styles.persona} onClick={() => open('/')}>
              <span className={styles.personaName}>Public website</span>
              <span className={styles.personaDesc}>No invitation link: details only, RSVP asks for the personal link</span>
              <span className={styles.personaPath}>/</span>
            </button>
          </li>
        </ul>
      </section>

      <section className={styles.section} aria-labelledby="dashboard">
        <h2 id="dashboard" className={styles.h2}>
          2 · Sign in to the dashboard as a team member
        </h2>
        <p className={styles.sectionIntro}>Pick a role on the sign-in screen. The interface adapts to what each role may do.</p>
        <dl className={styles.roles}>
          {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
            <div key={r}>
              <dt>{ROLE_LABELS[r]}</dt>
              <dd>{ROLE_DESCRIPTIONS[r]}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={styles.section} aria-labelledby="edge">
        <h2 id="edge" className={styles.h2}>
          3 · Try the edge cases
        </h2>
        <ul className={styles.edges}>
          <li>
            <button type="button" className={styles.link} onClick={() => open(`/invite/${demoErrorTokens.expired}`)}>
              Expired invitation link
            </button>
          </li>
          <li>
            <button type="button" className={styles.link} onClick={() => open(`/invite/${demoErrorTokens.revoked}`)}>
              Revoked invitation link
            </button>
          </li>
          <li>
            <button type="button" className={styles.link} onClick={() => open('/invite/not-a-real-token')}>
              Unknown invitation link
            </button>
          </li>
          <li>
            Open the <strong>Demo</strong> panel (bottom corner) to time-travel past the RSVP deadline or to the wedding day, simulate a slow or failing network, or force reduced motion.
          </li>
        </ul>
      </section>

      <section className={styles.honest} aria-labelledby="honest">
        <h2 id="honest" className={styles.h2}>
          What’s real and what’s simulated
        </h2>
        <div className={styles.columns}>
          <div>
            <h3 className={styles.h3}>Built and working</h3>
            <ul className={styles.facts}>
              {REAL.map((f) => (
                <li key={f.text}>
                  <Icon name={f.icon} size={16} />
                  {f.text}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className={styles.h3}>Simulated in this demo</h3>
            <ul className={styles.facts}>
              {SIMULATED.map((f) => (
                <li key={f.text}>
                  <Icon name={f.icon} size={16} />
                  {f.text}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </main>
  );
}
