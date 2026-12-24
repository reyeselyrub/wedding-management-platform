import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Monogram } from '@/components/ornaments/Monogram';
import { WaxSealImage } from '@/components/ornaments/WaxSealImage';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { LoadingState } from '@/components/ui/States';
import { appConfig } from '@/config/app.config';
import { isDemoRuntime } from '@/demo/runtime';
import { InvitationProvider, useInvitation } from '@/context/InvitationContext';
import { useOptionalWedding, useWedding } from '@/context/WeddingContext';
import { greeting } from '@/domain/guestDisplay';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { RsvpFlow } from '@/sections/rsvp/RsvpFlow';
import { RsvpSummary } from '@/sections/rsvp/RsvpSummary';
import { InvitationErrorView } from '@/sections/site/InvitationErrorView';
import type { InvitationContext, RSVP } from '@/types';
import { coupleNames, formatDate, formatDateTime } from '@/utils/format';
import styles from './RsvpPage.module.css';

export default function RsvpPage() {
  const { token = null } = useParams();
  const demoMode = isDemoRuntime && appConfig.demoMode;
  return (
    <InvitationProvider
      token={token}
      allowSessionRestore={!demoMode}
      scrubUrlTo={!demoMode && token ? '/rsvp' : undefined}
    >
      <RsvpScreen token={demoMode ? token : null} />
    </InvitationProvider>
  );
}

type Mode = 'auto' | 'editing' | 'success';

function RsvpScreen({ token }: { token: string | null }) {
  const w = useOptionalWedding();
  const demoMode = isDemoRuntime && appConfig.demoMode;
  const { state, reload } = useInvitation();
  const [mode, setMode] = useState<Mode>('auto');
  const [lastResult, setLastResult] = useState<RSVP | null>(null);
  useDocumentTitle(w ? `RSVP · ${coupleNames(w.couple)}` : 'RSVP');
  const backHref = demoMode ? (token ? `/invite/${encodeURIComponent(token)}` : '/') : '/invite';

  if (state.status === 'error') return <InvitationErrorView error={state.error} />;

  let content: React.ReactNode;
  if (state.status === 'loading') {
    content = <LoadingState label="Finding your invitation…" />;
  } else if (state.status === 'public' || !w) {
    content = (
      <div className={styles.notice}>
        <h1 className={styles.title}>RSVP with your personal link</h1>
        <p>
          Every invitation has its own private link so we can show your reserved seats and keep your details safe. Please open the link from your invitation message.
        </p>
        {w && (
          <p className={styles.small}>
            Can’t find it? Contact {w.contact.name} at <a href={`mailto:${w.contact.email}`}>{w.contact.email}</a>.
          </p>
        )}
        {demoMode && (
          <ButtonLink to="/demo" variant="secondary" className={styles.noticeAction}>
            Exploring the demo? Choose a guest
          </ButtonLink>
        )}
      </div>
    );
  } else {
    const ctx = state.data;
    if (mode === 'success' && lastResult) {
      content = (
        <Success
          invitation={{ ...ctx, rsvp: lastResult }}
          rsvp={lastResult}
          backHref={backHref}
          onEdit={() => setMode('editing')}
        />
      );
    } else if ((mode === 'editing' && ctx.canEdit) || (!ctx.rsvp && ctx.rsvpOpen)) {
      content = (
        <>
          <header className={styles.head}>
            <p className={styles.greeting}>{greeting(ctx)}</p>
            <h1 className={styles.title}>{ctx.rsvp ? 'Update your reply' : 'Kindly reply'}</h1>
            <p className={styles.deadline}>
              <Icon name="clock" size={16} /> Please respond by {formatDate(w.rsvp.deadline, w.timeZone)}
            </p>
          </header>
          <RsvpFlow
            key={`${ctx.invitationId}-${ctx.rsvp?.revision ?? 0}`}
            token={demoMode ? token : null}
            invitation={ctx}
            onSubmitted={(r) => {
              setLastResult(r);
              setMode('success');
              void reload();
            }}
            onCancel={ctx.rsvp ? () => setMode('auto') : undefined}
            onReloadLatest={() => {
              setMode('auto');
              void reload();
            }}
          />
        </>
      );
    } else if (ctx.rsvp) {
      content = <AlreadyReplied invitation={ctx} onEdit={() => setMode('editing')} />;
    } else {
      content = (
        <div className={styles.notice}>
          <h1 className={styles.title}>RSVPs have closed</h1>
          <p>
            Our RSVP deadline was {formatDate(w.rsvp.deadline, w.timeZone)}. If you still need to reply, please contact {w.contact.name} at{' '}
            <a href={`mailto:${w.contact.email}`}>{w.contact.email}</a> — we’ll do our best to help.
          </p>
        </div>
      );
    }
  }

  return (
    <div className={styles.page}>
      <header className={styles.bar}>
        <Link to={backHref} className={styles.back}>
          <Icon name="arrowLeft" size={18} /> Back to the invitation
        </Link>
        {w && (
          <Link
            to={backHref}
            state={{ skipEnvelope: true }}
            className={styles.logoLink}
            aria-label={`${coupleNames(w.couple)} — return to wedding homepage`}
            onClick={() => window.scrollTo({ top: 0, behavior: 'instant' })}
          >
            <Monogram size={34} />
          </Link>
        )}
      </header>
      <main id="main" className={styles.main}>
        <div className={styles.paper}>{content}</div>
      </main>
    </div>
  );
}

function AlreadyReplied({ invitation, onEdit }: { invitation: InvitationContext; onEdit: () => void }) {
  const w = useWedding();
  const rsvp = invitation.rsvp!;
  return (
    <div className={styles.replied}>
      <header className={styles.head}>
        <p className={styles.greeting}>{greeting(invitation)}</p>
        <h1 className={styles.title}>Your reply</h1>
        <p className={styles.small}>
          Received {formatDateTime(rsvp.submittedAt, w.timeZone)}
          {rsvp.revision > 1 && ` · last changed ${formatDateTime(rsvp.updatedAt, w.timeZone)}`}
        </p>
      </header>
      <RsvpSummary invitation={invitation} rsvp={rsvp} />
      {invitation.canEdit ? (
        <div className={styles.actions}>
          <Button onClick={onEdit} icon="edit">
            Edit response
          </Button>
          <p className={styles.small}>You can change your reply until {formatDate(w.rsvp.editableUntil, w.timeZone)}.</p>
        </div>
      ) : (
        <p className={styles.small}>
          Online changes are closed. If your plans change, please contact {w.contact.name} at <a href={`mailto:${w.contact.email}`}>{w.contact.email}</a>.
        </p>
      )}
    </div>
  );
}

function Success({ invitation, rsvp, backHref, onEdit }: { invitation: InvitationContext; rsvp: RSVP; backHref: string; onEdit: () => void }) {
  const w = useWedding();
  const ref = useRef<HTMLHeadingElement>(null);
  const attending = rsvp.responses.some((r) => r.attending);
  useEffect(() => {
    ref.current?.focus();
    window.scrollTo({ top: 0 });
  }, []);
  return (
    <div className={styles.success}>
      <WaxSealImage width={76} className={styles.seal} priority />
      <h1 ref={ref} tabIndex={-1} className={styles.title}>
        {rsvp.revision > 1 ? 'Your RSVP has been updated.' : 'Your RSVP has been received.'}
      </h1>
      <p className={styles.successLine}>{attending ? 'We can’t wait to celebrate with you.' : 'We’ll miss you dearly — thank you for letting us know.'}</p>
      <RsvpSummary invitation={invitation} rsvp={rsvp} />
      <div className={styles.actions}>
        <ButtonLink to={backHref} variant="primary">
          Back to the invitation
        </ButtonLink>
        {invitation.canEdit && (
          <Button variant="secondary" onClick={onEdit} icon="edit">
            Edit response
          </Button>
        )}
      </div>
      <p className={styles.small}>
        You can change your reply until {formatDate(w.rsvp.editableUntil, w.timeZone)}.
        {isDemoRuntime && appConfig.demoMode ? ' In this demo, responses are stored only in this browser.' : ''}
      </p>
    </div>
  );
}
