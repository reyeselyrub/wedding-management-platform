import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { srcSet } from '@/components/media/ResponsiveImage';
import { LoadingState } from '@/components/ui/States';
import { appConfig } from '@/config/app.config';
import { media } from '@/config/media';
import { InvitationProvider, useInvitation } from '@/context/InvitationContext';
import { useMotion } from '@/context/MotionContext';
import { useOptionalWedding } from '@/context/WeddingContext';
import { isDemoRuntime } from '@/demo/runtime';
import { envelopeName } from '@/domain/guestDisplay';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { invitationService } from '@/services';
import { EnvelopeIntro } from '@/sections/envelope/EnvelopeIntro';
import { InvitationLetter } from '@/sections/envelope/InvitationLetter';
import { InvitationErrorView } from '@/sections/site/InvitationErrorView';
import { envelopeSessionKeyFor } from '@/utils/envelope';
import { coupleNames } from '@/utils/format';
import styles from './GuestSitePage.module.css';

// The full site is a separate chunk, fetched while the guest looks at the envelope.
// Once it has arrived it is rendered directly: React.lazy would otherwise
// suspend for a moment on first render and flash the loading screen.
type SiteModule = typeof import('@/sections/site/GuestSite');
let siteModule: SiteModule | null = null;
const loadSite = () =>
  import('@/sections/site/GuestSite').then((m) => {
    siteModule = m;
    return m;
  });
const LazyGuestSite = lazy(loadSite);

type Phase = 'envelope' | 'letter' | 'site';

const sessionKey = (keySeed: string | null) => envelopeSessionKeyFor(keySeed);
const hasOpened = (keySeed: string | null) => {
  try {
    return sessionStorage.getItem(sessionKey(keySeed)) === '1';
  } catch {
    return false;
  }
};

export function GuestSitePage() {
  const { token = null } = useParams();
  const { pathname } = useLocation();
  const isCleanInviteRoute = pathname === '/invite';
  const demoMode = isDemoRuntime && appConfig.demoMode;
  return (
    <InvitationProvider
      token={token}
      allowSessionRestore={!demoMode && isCleanInviteRoute}
      requireSessionWhenNoToken={!demoMode && isCleanInviteRoute}
      scrubUrlTo={!demoMode && token ? '/invite' : undefined}
    >
      <GuestExperience key={token ?? (isCleanInviteRoute ? 'invite-session' : 'public')} token={demoMode ? token : null} />
    </InvitationProvider>
  );
}

function GuestExperience({ token }: { token: string | null }) {
  const wedding = useOptionalWedding();
  const { state } = useInvitation();
  const { state: routeState } = useLocation();
  const { reduced } = useMotion();
  const skipEnvelope = Boolean((routeState as { skipEnvelope?: boolean } | null)?.skipEnvelope);
  const invitation = state.status === 'ready' ? state.data : null;
  // Never pass raw bearer tokens into sessionStorage keys; use the non-secret invitationId once resolved.
  const envelopeKeySeed = invitation?.invitationId ?? token;
  const [phase, setPhase] = useState<Phase>(() => (skipEnvelope || hasOpened(envelopeKeySeed) ? 'site' : 'envelope'));
  const [leaving, setLeaving] = useState(false);
  /** Scroll position of the letter at the moment "Enter our wedding" was pressed. */
  const [leaveFrom, setLeaveFrom] = useState(0);
  const markedOpened = useRef(false);
  const leaveTimerRef = useRef<number | null>(null);
  useDocumentTitle(
    wedding ? `${coupleNames(wedding.couple)} · ${new Date(wedding.ceremony.start).getFullYear()}` : 'Wedding Invitation',
  );

  useEffect(
    () => () => {
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
    },
    [],
  );

  // Sync envelope-opened state once invitationId is resolved after URL scrubbing / cookie reload.
  useEffect(() => {
    if (invitation && hasOpened(invitation.invitationId)) {
      setPhase('site');
    }
  }, [invitation]);

  // Preload the full site chunk on user intent or once the letter is open (not during initial LCP).
  const preloadSite = useCallback(() => {
    void loadSite().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (phase === 'letter') preloadSite();
  }, [phase, preloadSite]);

  // Record "opened" once per page view via authorized guest session (or demo token).
  useEffect(() => {
    if (state.status === 'ready' && !markedOpened.current) {
      markedOpened.current = true;
      if (invitationService.markGuestOpened) {
        void invitationService.markGuestOpened().catch(() => undefined);
      } else if (token) {
        void invitationService.markOpened(token).catch(() => undefined);
      }
    }
  }, [token, state.status]);

  const handleOpened = useCallback(() => setPhase('letter'), []);

  // While the guest reads the letter, fetch the hero's flat-lay photograph so
  // it is already decoded when the site appears behind the letter.
  useEffect(() => {
    if (phase !== 'letter') return;
    const hero = media.invitationFlatlay;
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'image';
    link.type = 'image/avif';
    link.setAttribute('imagesrcset', srcSet(hero, 'avif'));
    link.setAttribute('imagesizes', '(min-width: 60rem) 1100px, (min-width: 48rem) 110vw, 160vw');
    document.head.appendChild(link);
    return () => link.remove();
  }, [phase]);

  useLayoutEffect(() => {
    if (leaving || phase === 'site') window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [leaving, phase]);

  const enterSite = useCallback(async () => {
    try {
      sessionStorage.setItem(sessionKey(envelopeKeySeed), '1');
    } catch {
      /* ignore */
    }
    // Make sure the site's code is ready, so no loading screen can flash.
    await loadSite().catch(() => undefined);
    if (reduced) {
      setPhase('site');
      return;
    }
    setLeaveFrom(window.scrollY);
    setLeaving(true);
    if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      setPhase('site');
      setLeaving(false);
    }, 900);
  }, [envelopeKeySeed, reduced]);

  const replay = useCallback(() => {
    try {
      sessionStorage.removeItem(sessionKey(envelopeKeySeed));
    } catch {
      /* ignore */
    }
    window.scrollTo(0, 0);
    setPhase('envelope');
  }, [envelopeKeySeed]);

  if (state.status === 'error') return <InvitationErrorView error={state.error} />;
  if (state.status === 'loading' || !wedding) return <LoadingState label="Opening your invitation…" />;

  return (
    <>
      {phase !== 'site' && (
        <main id={leaving ? undefined : 'main'} className={styles.overlay} data-phase={phase} data-leaving={leaving || undefined} style={leaving ? { top: -leaveFrom } : undefined}>
          {phase === 'envelope' && (
            <>
              <h1 className="visually-hidden">A wedding invitation for {envelopeName(invitation)}</h1>
              <EnvelopeIntro guestName={envelopeName(invitation)} ready onOpened={handleOpened} onIntent={preloadSite} />
            </>
          )}
          {phase === 'letter' && <InvitationLetter invitation={invitation} onEnter={enterSite} leaving={leaving} />}
        </main>
      )}
      {(phase === 'site' || leaving) && (
        <div className={styles.site} data-entering={leaving || undefined}>
          {siteModule ? (
            <siteModule.default token={token} invitation={invitation} invitationLoading={false} onReplay={replay} />
          ) : (
            <Suspense fallback={<LoadingState label="Unfolding the details…" />}>
              <LazyGuestSite token={token} invitation={invitation} invitationLoading={false} onReplay={replay} />
            </Suspense>
          )}
        </div>
      )}
    </>
  );
}
