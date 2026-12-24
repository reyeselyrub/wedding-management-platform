import { useEffect, useRef } from 'react';
import { Divider } from '@/components/ornaments/Divider';
import type { InvitationContext } from '@/types';
import { Celebration } from './Celebration';
import { ContactCalendar } from './ContactCalendar';
import { Countdown } from './Countdown';
import { DressCode } from './DressCode';
import { Faq } from './Faq';
import { Hero } from './Hero';
import { LoveStory } from './LoveStory';
import { MusicPlayer } from './MusicPlayer';
import { Registry } from './Registry';
import { RsvpCallout } from './RsvpCallout';
import { Schedule } from './Schedule';
import { SiteFooter } from './SiteFooter';
import { SiteHeader } from './SiteHeader';
import { Travel } from './Travel';
import { WeddingParty } from './WeddingParty';
import { Welcome } from './Welcome';

interface GuestSiteProps {
  token: string | null;
  invitation: InvitationContext | null;
  invitationLoading: boolean;
  onReplay: () => void;
}

/**
 * The wedding website, composed of independent sections. Each section reads
 * wedding data from context; personalised pieces receive the invitation.
 * Order follows the emotional arc: welcome → story → logistics → RSVP.
 */
export default function GuestSite({ token, invitation, invitationLoading, onReplay }: GuestSiteProps) {
  const rsvpHref = token ? `/invite/${encodeURIComponent(token)}/rsvp` : '/rsvp';
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    // After the letter is put away, move focus to the page so keyboard users start at the top.
    mainRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <>
      <SiteHeader rsvpHref={rsvpHref} onReplay={onReplay} />
      <main id="main" ref={mainRef} tabIndex={-1} style={{ outline: 'none' }}>
        <Hero />
        <Welcome invitation={invitation} loading={invitationLoading} rsvpHref={rsvpHref} />
        <Countdown />
        <MusicPlayer />
        <LoveStory />
        <Celebration />
        <Schedule />
        <DressCode />
        <Travel />
        <Registry />
        <Divider />
        <WeddingParty />
        <RsvpCallout invitation={invitation} rsvpHref={rsvpHref} />
        <ContactCalendar />
        {/* Questions & answers close the page, just before the footer (Update 2). */}
        <Faq />
      </main>
      <SiteFooter onReplay={onReplay} />
    </>
  );
}
