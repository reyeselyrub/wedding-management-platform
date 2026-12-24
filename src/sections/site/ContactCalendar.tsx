import { useMemo } from 'react';
import { Botanical } from '@/components/ornaments/Botanical';
import { Button, ButtonAnchor } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Reveal } from '@/components/ui/Reveal';
import { useToast } from '@/context/ToastContext';
import { useWedding } from '@/context/WeddingContext';
import { buildIcs, CalendarError, detectCalendarPlatform, googleCalendarUrl, weddingCalendarEvent } from '@/utils/calendar';
import { clock } from '@/utils/clock';
import { downloadText, openCalendarFile } from '@/utils/download';
import { formatLongDate } from '@/utils/format';
import styles from './ContactCalendar.module.css';

export function ContactCalendar() {
  const w = useWedding();
  const toast = useToast();
  const platform = useMemo(() => detectCalendarPlatform(), []);
  const isMobileCalendar = platform === 'ios' || platform === 'android';
  // Built from the central config; a configuration problem shows a friendly state.
  const { event, calendarError } = useMemo(() => {
    try {
      return { event: weddingCalendarEvent(w, window.location.origin), calendarError: null };
    } catch (e) {
      return { event: null, calendarError: e instanceof CalendarError ? e.message : 'Calendar details are unavailable.' };
    }
  }, [w]);

  const calendarSlug = `${w.couple.partnerOne.firstName}-${w.couple.partnerTwo.firstName}-wedding`.toLowerCase();

  const downloadIcs = () => {
    if (!event) return;
    try {
      downloadText(buildIcs(event, clock.now()), `${calendarSlug}.ics`, 'text/calendar');
      toast('Calendar file downloaded — open it to add the wedding to your calendar.');
    } catch {
      toast('We couldn’t create the calendar file. Please add the date manually.', 'error');
    }
  };

  const addNativeCalendar = () => {
    if (!event) return;
    try {
      openCalendarFile(buildIcs(event, clock.now()), `${calendarSlug}.ics`, platform === 'ios');
      toast(
        platform === 'ios'
          ? 'Opening your calendar invite — tap Add to save the date.'
          : 'Calendar file ready — open it to save the event in your calendar app.',
      );
    } catch {
      toast('We couldn’t create the calendar file. Please add the date manually.', 'error');
    }
  };

  return (
    <section id="contact" className={styles.section} aria-labelledby="contact-title">
      <div className={styles.grid}>
        <Reveal className={styles.panel}>
          <p className="eyebrow">Save the date</p>
          <h2 id="contact-title" className={styles.title}>
            Add it to your calendar
          </h2>
          <p className={styles.date}>{formatLongDate(w.ceremony.start, w.timeZone)}</p>
          {event ? (
            <div className={styles.actions}>
              {isMobileCalendar ? (
                <>
                  <Button onClick={addNativeCalendar} icon="calendar" variant="primary">
                    Add to Calendar
                  </Button>
                  <ButtonAnchor href={googleCalendarUrl(event)} icon="calendar" variant="secondary">
                    Google Calendar (web)
                  </ButtonAnchor>
                </>
              ) : (
                <>
                  <ButtonAnchor href={googleCalendarUrl(event)} icon="calendar" variant="primary">
                    Google Calendar
                  </ButtonAnchor>
                  <Button onClick={downloadIcs} icon="download" variant="secondary">
                    Apple / Outlook (.ics)
                  </Button>
                </>
              )}
            </div>
          ) : (
            <p className={styles.error} role="alert">
              <Icon name="alert" size={18} /> {calendarError} Please note the date above.
            </p>
          )}
        </Reveal>
        <Reveal className={styles.panel} delay={120}>
          <p className="eyebrow">Questions?</p>
          <h2 className={styles.title}>Please contact our coordinator</h2>
          <div className={styles.contact}>
            <p className={styles.name}>{w.contact.name}</p>
            <p className={styles.role}>{w.contact.role}</p>
            <a href={`mailto:${w.contact.email}`} className={styles.link}>
              <Icon name="mail" size={18} /> {w.contact.email}
            </a>
            {w.contact.phone && (
              <a href={`tel:${w.contact.phone.replace(/\s/g, '')}`} className={styles.link}>
                <Icon name="phone" size={18} /> {w.contact.phone}
              </a>
            )}
            {w.contact.availability && <p className={styles.availability}>{w.contact.availability}</p>}
          </div>
        </Reveal>
      </div>
      <Botanical variant="cypress" draw className={styles.cypress} />
    </section>
  );
}
