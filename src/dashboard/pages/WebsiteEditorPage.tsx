import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Checkbox, SelectField, TextArea, TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { appConfig } from '@/config/app.config';
import { useAuth } from '@/context/AuthContext';
import { isDemoRuntime } from '@/demo/runtime';
import { useToast } from '@/context/ToastContext';
import { useOptionalWedding, useWeddingActions } from '@/context/WeddingContext';
import { useAsync } from '@/hooks/useAsync';
import { weddingService } from '@/services';
import { errorMessage } from '@/services/errors';
import type { Accommodation, RegistryKind, ShuttleRun, Venue, WeddingTimelineItem, TimelineIcon, Wedding, WeddingEvent, WeddingPartyMember } from '@/types';
import { formatLongDate } from '@/utils/format';
import { createId } from '@/utils/ids';
import { datePart, daysBetween, shiftDays, timePart, withDate, withTime, zonedIso } from '@/utils/zonedTime';
import { PageHeader } from '../components/PageHeader';
import { AsyncBoundary } from '../components/PageStates';
import styles from '../dashboard.module.css';
import s from './WebsiteEditorPage.module.css';

const SECTIONS = [
  { id: 'couple', label: 'Couple & date' },
  { id: 'welcome', label: 'Welcome & letter' },
  { id: 'story', label: 'Love story' },
  { id: 'events', label: 'Ceremony & reception' },
  { id: 'venues', label: 'Venues' },
  { id: 'timeline', label: 'Day timeline' },
  { id: 'dress', label: 'Dress code' },
  { id: 'hotels', label: 'Accommodations' },
  { id: 'transport', label: 'Transportation' },
  { id: 'registry', label: 'Registry' },
  { id: 'party', label: 'Wedding party' },
  { id: 'faq', label: 'FAQ' },
  { id: 'contact', label: 'Contact & music' },
  { id: 'rsvp', label: 'RSVP deadline' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];

const TIMELINE_ICONS: TimelineIcon[] = ['arrival', 'rings', 'glass', 'dinner', 'dance', 'music', 'cake', 'sparkler'];
const PARTY_ROLES: WeddingPartyMember['role'][] = ['Maid of Honor', 'Best Man', 'Bridesmaid', 'Groomsman', 'Parent of the Bride', 'Parent of the Groom', 'Parents of the Bride', 'Parents of the Groom', 'Officiant', 'Flower Girl', 'Ring Bearer'];
const PARTY_GROUPS: Array<{ value: WeddingPartyMember['group']; label: string }> = [
  { value: 'honor', label: 'Honor attendants' },
  { value: 'bridesmaids', label: 'Bridesmaids' },
  { value: 'groomsmen', label: 'Groomsmen' },
  { value: 'parents', label: 'Parents' },
  { value: 'special', label: 'Special roles' },
];

const COMMON_TIME_ZONES: Array<{ value: string; label: string; shortLabel: string }> = [
  { value: 'Europe/Rome', label: 'Europe/Rome (CET/CEST)', shortLabel: 'CEST' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)', shortLabel: 'BST' },
  { value: 'Europe/Paris', label: 'Europe/Paris (CET/CEST)', shortLabel: 'CEST' },
  { value: 'America/New_York', label: 'America/New_York (Eastern)', shortLabel: 'ET' },
  { value: 'America/Chicago', label: 'America/Chicago (Central)', shortLabel: 'CT' },
  { value: 'America/Denver', label: 'America/Denver (Mountain)', shortLabel: 'MT' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (Pacific)', shortLabel: 'PT' },
  { value: 'America/Toronto', label: 'America/Toronto (Eastern)', shortLabel: 'ET' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo (JST)', shortLabel: 'JST' },
  { value: 'Australia/Sydney', label: 'Australia/Sydney (AEST/AEDT)', shortLabel: 'AEST' },
  { value: 'UTC', label: 'UTC', shortLabel: 'UTC' },
];

const lines = (v: string[]) => v.join('\n');
const toLines = (v: string) => v.split('\n');
const cleanLines = (v: string[]) => v.map((x) => x.trim()).filter(Boolean);
const isUrl = (v: string) => /^https?:\/\/\S+\.\S+/.test(v.trim());
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

/** Client-side checks for a friendlier form. The service validates again on save. */
function validate(w: Wedding): Array<{ section: SectionId; message: string }> {
  const e: Array<{ section: SectionId; message: string }> = [];
  if (!w.couple.partnerOne.firstName.trim() || !w.couple.partnerTwo.firstName.trim()) e.push({ section: 'couple', message: 'Both first names are required.' });
  if (!w.hero.statement.trim()) e.push({ section: 'welcome', message: 'The hero statement can’t be empty.' });
  if (new Date(w.ceremony.end) <= new Date(w.ceremony.start)) e.push({ section: 'events', message: 'The ceremony must end after it starts.' });
  if (new Date(w.reception.end) <= new Date(w.reception.start)) e.push({ section: 'events', message: 'The reception must end after it starts.' });
  if (new Date(w.rsvp.deadline) >= new Date(w.ceremony.start)) e.push({ section: 'rsvp', message: 'The RSVP deadline must be before the ceremony.' });
  if (new Date(w.rsvp.editableUntil) < new Date(w.rsvp.deadline)) e.push({ section: 'rsvp', message: 'Editing can’t close before the RSVP deadline.' });
  if (w.settings?.guestCapacity != null && (!Number.isInteger(w.settings.guestCapacity) || w.settings.guestCapacity < 1 || w.settings.guestCapacity > 5000)) {
    e.push({ section: 'rsvp', message: 'Guest capacity must be a whole number between 1 and 5,000.' });
  }
  if (w.settings?.replyToEmail && !isEmail(w.settings.replyToEmail)) {
    e.push({ section: 'couple', message: 'The reply-to email address isn’t valid.' });
  }
  if (!isEmail(w.contact.email)) e.push({ section: 'contact', message: 'The contact email address isn’t valid.' });
  w.venues.forEach((v) => {
    if (!v.name.trim()) e.push({ section: 'venues', message: 'Every venue needs a name.' });
    if (!isUrl(v.mapLinks.google) || !isUrl(v.mapLinks.apple)) e.push({ section: 'venues', message: `Map links for ${v.name || 'a venue'} must start with https://` });
  });
  w.accommodations.forEach((a) => {
    if (!a.name.trim()) e.push({ section: 'hotels', message: 'Every hotel needs a name.' });
    if (!isUrl(a.bookingUrl)) e.push({ section: 'hotels', message: `The booking link for ${a.name || 'a hotel'} must start with https://` });
  });
  w.registry.forEach((r) => {
    if (!r.name.trim() || !isUrl(r.url)) e.push({ section: 'registry', message: `Registry “${r.name || 'untitled'}” needs a name and an https:// link.` });
  });
  w.faq.forEach((f) => {
    if (!f.question.trim() || !f.answer.trim()) e.push({ section: 'faq', message: 'Every FAQ needs a question and an answer.' });
  });
  w.weddingParty.forEach((p) => {
    if (!p.name.trim()) e.push({ section: 'party', message: 'Every wedding party member needs a name.' });
  });
  w.timeline.forEach((t) => {
    if (!t.title.trim()) e.push({ section: 'timeline', message: 'Every timeline moment needs a title.' });
  });
  return e;
}

function normalise(w: Wedding): Wedding {
  return {
    ...w,
    couple: { ...w.couple, monogram: [w.couple.partnerOne.firstName.trim().charAt(0).toUpperCase(), w.couple.partnerTwo.firstName.trim().charAt(0).toUpperCase()] },
    letter: { ...w.letter, opening: cleanLines(w.letter.opening) },
    ceremony: { ...w.ceremony, notes: cleanLines(w.ceremony.notes) },
    reception: { ...w.reception, notes: cleanLines(w.reception.notes) },
    dressCode: { ...w.dressCode, details: cleanLines(w.dressCode.details) },
    timeline: [...w.timeline].sort((a, b) => a.time.localeCompare(b.time)),
  };
}

export default function WebsiteEditorPage() {
  const baseline = useAsync(() => weddingService.getWedding());
  return (
    <div className={styles.page}>
      <PageHeader title="Website editor" intro="Edit what guests see. Changes stay private until you save, and you can preview them on the real site first." />
      <AsyncBoundary state={baseline} reload={baseline.reload} label="Loading website content…">
        {(saved) => <Editor saved={saved} onSaved={baseline.setData} />}
      </AsyncBoundary>
    </div>
  );
}

function Editor({ saved, onSaved }: { saved: Wedding; onSaved: (w: Wedding) => void }) {
  const current = useOptionalWedding() ?? saved;
  const { can } = useAuth();
  const canManageSettings = can('settings.manage');
  const { setPreview, refresh, previewing } = useWeddingActions();
  const toast = useToast();
  const navigate = useNavigate();
  // When returning from a preview, keep editing the previewed draft.
  const [draft, setDraft] = useState<Wedding>(() => structuredClone(previewing ? current : saved));
  const [section, setSection] = useState<SectionId>('couple');
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved]);
  const errors = useMemo(() => validate(draft), [draft]);
  const tz = draft.timeZone;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const update = (fn: (w: Wedding) => void) =>
    setDraft((prev) => {
      const next = structuredClone(prev);
      fn(next);
      return next;
    });

  const save = async () => {
    if (errors.length) {
      setShowErrors(true);
      setSection(errors[0]!.section);
      return;
    }
    setSaving(true);
    try {
      const { id: _id, slug: _slug, ...normalized } = normalise(draft);
      const content = {
        ...normalized,
        settings: normalized.settings
          ? {
              ...normalized.settings,
              ...(canManageSettings
                ? {}
                : {
                    isPublic: saved.settings?.isPublic ?? normalized.settings.isPublic,
                    replyToEmail: saved.settings?.replyToEmail ?? normalized.settings.replyToEmail,
                  }),
            }
          : undefined,
      };
      const result = await weddingService.updateWedding(content);
      setPreview(null);
      await refresh();
      onSaved(result);
      setDraft(structuredClone(result));
      setShowErrors(false);
      toast('Website updated. Guests will see the changes on their next visit.');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const preview = () => {
    setPreview(normalise(draft));
    navigate('/');
  };

  const sectionErrors = (id: SectionId) => errors.filter((e) => e.section === id).length;

  const changeWeddingDate = (date: string) => {
    if (!date) return;
    const delta = daysBetween(datePart(draft.ceremony.start), date);
    if (!delta) return;
    update((w) => {
      const sh = (iso: string) => shiftDays(iso, delta, tz);
      const shiftEvent = (ev: WeddingEvent) => {
        if (ev.arrivalTime) ev.arrivalTime = sh(ev.arrivalTime);
        ev.start = sh(ev.start);
        ev.end = sh(ev.end);
        ev.moments.forEach((m) => (m.time = sh(m.time)));
      };
      shiftEvent(w.ceremony);
      shiftEvent(w.reception);
      w.timeline.forEach((t) => (t.time = sh(t.time)));
      w.transportation.shuttles.forEach((r) => {
        r.pickupTime = sh(r.pickupTime);
        r.returnTime = sh(r.returnTime);
      });
    });
  };

  const venueOptions = draft.venues.map((v) => ({ value: v.id, label: v.name || 'Untitled venue' }));
  const timeZoneOptions = useMemo(() => {
    const exists = COMMON_TIME_ZONES.some((z) => z.value === draft.timeZone);
    return exists
      ? COMMON_TIME_ZONES.map((z) => ({ value: z.value, label: z.label }))
      : [{ value: draft.timeZone, label: `${draft.timeZone} (${draft.timeZoneLabel})` }, ...COMMON_TIME_ZONES.map((z) => ({ value: z.value, label: z.label }))];
  }, [draft.timeZone, draft.timeZoneLabel]);

  const panels: Record<SectionId, ReactNode> = {
    couple: (
      <>
        <div className={styles.formGrid}>
          <TextField label="Partner one, first name" value={draft.couple.partnerOne.firstName} onChange={(e) => update((w) => void (w.couple.partnerOne.firstName = e.target.value))} />
          <TextField label="Partner one, last name" optional value={draft.couple.partnerOne.lastName} onChange={(e) => update((w) => void (w.couple.partnerOne.lastName = e.target.value))} />
          <TextField label="Partner two, first name" value={draft.couple.partnerTwo.firstName} onChange={(e) => update((w) => void (w.couple.partnerTwo.firstName = e.target.value))} />
          <TextField label="Partner two, last name" optional value={draft.couple.partnerTwo.lastName} onChange={(e) => update((w) => void (w.couple.partnerTwo.lastName = e.target.value))} />
          <TextField
            label="Wedding date"
            type="date"
            value={datePart(draft.ceremony.start)}
            onChange={(e) => changeWeddingDate(e.target.value)}
          />
          <TextField label="Ceremony starts" type="time" value={timePart(draft.ceremony.start)} onChange={(e) => e.target.value && update((w) => void (w.ceremony.start = withTime(w.ceremony.start, e.target.value, tz)))} />
          <TextField label="City" value={draft.location.city} onChange={(e) => update((w) => void (w.location.city = e.target.value))} />
          <TextField label="Region" optional value={draft.location.region} onChange={(e) => update((w) => void (w.location.region = e.target.value))} />
          <TextField label="Country" value={draft.location.country} onChange={(e) => update((w) => void (w.location.country = e.target.value))} />
          <SelectField
            label="Time zone"
            value={draft.timeZone}
            options={timeZoneOptions}
            hint="All ceremony, reception, and RSVP times are formatted in this IANA time zone."
            onChange={(e) => {
              const nextTz = e.target.value;
              const match = COMMON_TIME_ZONES.find((z) => z.value === nextTz);
              update((w) => {
                w.timeZone = nextTz;
                w.timeZoneLabel = match?.shortLabel ?? nextTz;
              });
            }}
          />
        </div>
        {draft.settings && (
          <fieldset className={s.group} style={{ marginTop: '1.25rem' }}>
            <legend>Privacy &amp; reply-to settings</legend>
            <div className={styles.formGrid}>
              <div className={styles.full}>
                <Checkbox
                  label="Allow public wedding site access"
                  description={
                    canManageSettings
                      ? 'When off, only authenticated team members can view wedding details. Private settings are never exposed publicly.'
                      : 'Only the wedding owner can change site visibility.'
                  }
                  checked={draft.settings.isPublic}
                  disabled={!canManageSettings}
                  onChange={(e) =>
                    update((w) => {
                      if (w.settings) w.settings.isPublic = e.target.checked;
                    })
                  }
                />
              </div>
              <TextField
                label="Reply-to email"
                type="email"
                optional
                className={styles.full}
                value={draft.settings.replyToEmail ?? ''}
                disabled={!canManageSettings}
                hint={
                  canManageSettings
                    ? 'Private email address used for guest replies once email delivery is enabled.'
                    : 'Only the wedding owner can edit the reply-to email.'
                }
                onChange={(e) =>
                  update((w) => {
                    if (w.settings) w.settings.replyToEmail = e.target.value.trim() || null;
                  })
                }
              />
            </div>
          </fieldset>
        )}
        <p className={styles.muted}>
          Changing the wedding date moves the ceremony, reception, timeline and shuttles together, and the countdown and calendar files follow. The monogram on the wax seal uses both first
          initials.
        </p>
      </>
    ),
    welcome: (
      <div className={styles.formGrid}>
        <TextField label="Hero kicker" optional hint="Not shown at the moment: the homepage hero is the stationery card, which uses the host line below." className={styles.full} value={draft.hero.kicker} onChange={(e) => update((w) => void (w.hero.kicker = e.target.value))} maxLength={80} />
        <TextArea label="Hero statement" className={styles.full} rows={2} value={draft.hero.statement} onChange={(e) => update((w) => void (w.hero.statement = e.target.value))} limit={200} />
        <TextArea
          label="Invitation letter"
          className={styles.full}
          rows={5}
          hint="One line per row, exactly as it should appear on the letter."
          value={lines(draft.letter.opening)}
          onChange={(e) => update((w) => void (w.letter.opening = toLines(e.target.value)))}
        />
        <TextField label="Host line" hint="Shown on the homepage hero card, under the names." className={styles.full} value={draft.letter.hostLine} onChange={(e) => update((w) => void (w.letter.hostLine = e.target.value))} />
      </div>
    ),
    story: (
      <ListEditor
        items={draft.story}
        itemLabel={(c) => c.title || 'Untitled chapter'}
        noun="chapter"
        onChange={(story) => update((w) => void (w.story = story))}
        create={() => ({ id: createId('story'), title: '', dateLabel: '', body: '', stamp: 'New chapter' })}
        render={(c, set) => (
          <div className={styles.formGrid}>
            <TextField label="Title" value={c.title} onChange={(e) => set({ ...c, title: e.target.value })} />
            <TextField label="When" value={c.dateLabel} onChange={(e) => set({ ...c, dateLabel: e.target.value })} hint="e.g. Autumn 2019" />
            <TextArea label="Story" className={styles.full} rows={4} value={c.body} onChange={(e) => set({ ...c, body: e.target.value })} limit={600} />
            <TextField label="Stamp caption" value={c.stamp} onChange={(e) => set({ ...c, stamp: e.target.value })} maxLength={24} />
          </div>
        )}
      />
    ),
    events: (
      <div className={s.stack}>
        {(['ceremony', 'reception'] as const).map((key) => {
          const ev = draft[key];
          const setEv = (fn: (e: WeddingEvent) => void) => update((w) => fn(w[key]));
          return (
            <fieldset key={key} className={s.group}>
              <legend>{key === 'ceremony' ? 'Ceremony' : 'Reception'}</legend>
              <div className={styles.formGrid}>
                <TextField label="Title" value={ev.title} onChange={(e) => setEv((x) => void (x.title = e.target.value))} />
                <SelectField label="Venue" value={ev.venueId} options={venueOptions} onChange={(e) => setEv((x) => void (x.venueId = e.target.value))} />
                <TextArea label="Description" className={styles.full} rows={2} value={ev.description} onChange={(e) => setEv((x) => void (x.description = e.target.value))} limit={300} />
                {key === 'ceremony' && (
                  <TextField label="Guests arrive" type="time" value={ev.arrivalTime ? timePart(ev.arrivalTime) : ''} onChange={(e) => e.target.value && setEv((x) => void (x.arrivalTime = withTime(x.start, e.target.value, tz)))} />
                )}
                <TextField label="Starts" type="time" value={timePart(ev.start)} onChange={(e) => e.target.value && setEv((x) => void (x.start = withTime(x.start, e.target.value, tz)))} />
                <TextField label="Ends" type="time" value={timePart(ev.end)} onChange={(e) => e.target.value && setEv((x) => void (x.end = withTime(x.end, e.target.value, tz)))} />
                <TextArea label="Notes for guests" optional className={styles.full} rows={3} hint="One note per line." value={lines(ev.notes)} onChange={(e) => setEv((x) => void (x.notes = toLines(e.target.value)))} />
                {key === 'ceremony' && (
                  <TextArea label="Photography note" optional className={styles.full} rows={2} value={ev.photographyNote ?? ''} onChange={(e) => setEv((x) => void (x.photographyNote = e.target.value || undefined))} />
                )}
              </div>
              {key === 'reception' && (
                <ListEditor
                  items={ev.moments.map((m, i) => ({ ...m, id: `m${i}` }))}
                  noun="moment"
                  itemLabel={(m) => m.label || 'New moment'}
                  onChange={(moments) => setEv((x) => void (x.moments = moments.map(({ id: _id, ...m }) => m)))}
                  create={() => ({ id: 'new', label: '', time: ev.end })}
                  compact
                  render={(m, set) => (
                    <div className={styles.formGrid}>
                      <TextField label="Moment" value={m.label} onChange={(e) => set({ ...m, label: e.target.value })} />
                      <TextField label="Time" type="time" value={timePart(m.time)} onChange={(e) => e.target.value && set({ ...m, time: withTime(m.time, e.target.value, tz) })} />
                    </div>
                  )}
                />
              )}
            </fieldset>
          );
        })}
      </div>
    ),
    venues: (
      <ListEditor
        items={draft.venues}
        noun="venue"
        itemLabel={(v) => v.name || 'Untitled venue'}
        canRemove={(v) => v.id !== draft.ceremony.venueId && v.id !== draft.reception.venueId}
        removeHint="Venues used by the ceremony or reception can’t be removed."
        onChange={(venues) => update((w) => void (w.venues = venues))}
        create={(): Venue => ({ id: createId('venue'), name: '', street: '', city: draft.location.city, region: draft.location.region, postalCode: '', country: draft.location.country, mapLinks: { google: 'https://', apple: 'https://' } })}
        render={(v, set) => (
          <div className={styles.formGrid}>
            <TextField label="Name" value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} />
            <TextField label="Space" optional value={v.space ?? ''} onChange={(e) => set({ ...v, space: e.target.value || undefined })} hint="e.g. Lemon garden" />
            <TextField label="Street" className={styles.full} value={v.street} onChange={(e) => set({ ...v, street: e.target.value })} />
            <TextField label="Postal code" value={v.postalCode} onChange={(e) => set({ ...v, postalCode: e.target.value })} />
            <TextField label="City" value={v.city} onChange={(e) => set({ ...v, city: e.target.value })} />
            <TextField label="Region" value={v.region} onChange={(e) => set({ ...v, region: e.target.value })} />
            <TextField label="Country" value={v.country} onChange={(e) => set({ ...v, country: e.target.value })} />
            <TextField label="Google Maps link" type="url" className={styles.full} value={v.mapLinks.google} onChange={(e) => set({ ...v, mapLinks: { ...v.mapLinks, google: e.target.value } })} />
            <TextField label="Apple Maps link" type="url" className={styles.full} value={v.mapLinks.apple} onChange={(e) => set({ ...v, mapLinks: { ...v.mapLinks, apple: e.target.value } })} />
          </div>
        )}
      />
    ),
    timeline: (
      <ListEditor
        items={draft.timeline}
        noun="moment"
        itemLabel={(t) => `${timePart(t.time)} · ${t.title || 'Untitled'}`}
        onChange={(timeline) => update((w) => void (w.timeline = timeline))}
        create={(): WeddingTimelineItem => ({ id: createId('tl'), time: draft.reception.end, title: '', icon: 'sparkler' as TimelineIcon })}
        render={(t, set) => (
          <div className={styles.formGrid}>
            <TextField label="Title" value={t.title} onChange={(e) => set({ ...t, title: e.target.value })} />
            <TextField label="Time" type="time" value={timePart(t.time)} onChange={(e) => e.target.value && set({ ...t, time: withTime(t.time, e.target.value, tz) })} />
            <TextField label="Description" optional className={styles.full} value={t.description ?? ''} onChange={(e) => set({ ...t, description: e.target.value || undefined })} />
            <SelectField label="Icon" value={t.icon} options={TIMELINE_ICONS.map((i) => ({ value: i, label: i[0]!.toUpperCase() + i.slice(1) }))} onChange={(e) => set({ ...t, icon: e.target.value as TimelineIcon })} />
          </div>
        )}
        footnote="Moments are sorted by time when you save."
      />
    ),
    dress: (
      <div className={s.stack}>
        <div className={styles.formGrid}>
          <TextField label="Dress code" value={draft.dressCode.name} onChange={(e) => update((w) => void (w.dressCode.name = e.target.value))} />
          <TextArea label="Summary" className={styles.full} rows={2} value={draft.dressCode.summary} onChange={(e) => update((w) => void (w.dressCode.summary = e.target.value))} />
          <TextArea label="Details" className={styles.full} rows={4} hint="One tip per line." value={lines(draft.dressCode.details)} onChange={(e) => update((w) => void (w.dressCode.details = toLines(e.target.value)))} />
          <TextArea label="Palette note" className={styles.full} rows={2} value={draft.dressCode.paletteNote} onChange={(e) => update((w) => void (w.dressCode.paletteNote = e.target.value))} />
        </div>
        <ListEditor
          items={draft.dressCode.palette.map((p, i) => ({ ...p, id: `sw${i}` }))}
          noun="colour"
          compact
          itemLabel={(p) => p.name || p.hex}
          onChange={(palette) => update((w) => void (w.dressCode.palette = palette.map(({ id: _id, ...p }) => p)))}
          create={() => ({ id: 'new', name: '', hex: '#CFA9A5' })}
          render={(p, set) => (
            <div className={styles.formGrid}>
              <TextField label="Colour name" value={p.name} onChange={(e) => set({ ...p, name: e.target.value })} />
              <TextField label="Colour" type="color" value={p.hex} onChange={(e) => set({ ...p, hex: e.target.value.toUpperCase() })} className={s.colorField} />
            </div>
          )}
        />
      </div>
    ),
    hotels: (
      <ListEditor
        items={draft.accommodations}
        noun="hotel"
        itemLabel={(a) => a.name || 'Untitled hotel'}
        onChange={(accommodations) => update((w) => void (w.accommodations = accommodations))}
        create={(): Accommodation => ({
          id: createId('hotel'),
          name: '',
          description: '',
          address: '',
          distanceKm: 5,
          travelMinutes: 10,
          travelMode: 'car' as const,
          bookingDeadline: datePart(draft.rsvp.deadline),
          bookingUrl: 'https://',
        })}
        render={(a, set) => (
          <div className={styles.formGrid}>
            <TextField label="Name" value={a.name} onChange={(e) => set({ ...a, name: e.target.value })} />
            <TextField label="Address" value={a.address} onChange={(e) => set({ ...a, address: e.target.value })} />
            <TextArea label="Description" className={styles.full} rows={2} value={a.description} onChange={(e) => set({ ...a, description: e.target.value })} />
            <TextField label="Distance (km)" type="number" min={0} step={0.1} value={a.distanceKm} onChange={(e) => set({ ...a, distanceKm: Number(e.target.value) || 0 })} />
            <TextField label="Travel time (minutes)" type="number" min={0} value={a.travelMinutes} onChange={(e) => set({ ...a, travelMinutes: Number(e.target.value) || 0 })} />
            <SelectField
              label="Travel by"
              value={a.travelMode}
              options={[
                { value: 'car', label: 'Car' },
                { value: 'walk', label: 'On foot' },
                { value: 'shuttle', label: 'Shuttle' },
              ]}
              onChange={(e) => set({ ...a, travelMode: e.target.value as typeof a.travelMode })}
            />
            <TextField label="Book by" type="date" value={a.bookingDeadline} onChange={(e) => set({ ...a, bookingDeadline: e.target.value })} />
            <TextField label="Room block" optional value={a.blockName ?? ''} onChange={(e) => set({ ...a, blockName: e.target.value || undefined })} />
            <TextField label="Block rate" optional value={a.blockRate ?? ''} onChange={(e) => set({ ...a, blockRate: e.target.value || undefined })} />
            <TextField label="Booking code" optional value={a.bookingCode ?? ''} onChange={(e) => set({ ...a, bookingCode: e.target.value || undefined })} />
            <TextField label="Phone" optional type="tel" value={a.phone ?? ''} onChange={(e) => set({ ...a, phone: e.target.value || undefined })} />
            <TextField label="Booking link" type="url" className={styles.full} value={a.bookingUrl} onChange={(e) => set({ ...a, bookingUrl: e.target.value })} />
            <Checkbox label="Feature this hotel" checked={!!a.featured} onChange={(e) => set({ ...a, featured: e.target.checked || undefined })} />
          </div>
        )}
      />
    ),
    transport: (
      <div className={s.stack}>
        <div className={styles.formGrid}>
          <TextArea label="Parking" className={styles.full} rows={2} value={draft.transportation.parking} onChange={(e) => update((w) => void (w.transportation.parking = e.target.value))} />
          <TextArea label="Valet" optional className={styles.full} rows={2} value={draft.transportation.valet ?? ''} onChange={(e) => update((w) => void (w.transportation.valet = e.target.value || undefined))} />
          <TextArea label="Taxis & rideshare" className={styles.full} rows={2} value={draft.transportation.rideshare} onChange={(e) => update((w) => void (w.transportation.rideshare = e.target.value))} />
          <TextArea label="Accessibility" optional className={styles.full} rows={2} value={draft.transportation.accessibility ?? ''} onChange={(e) => update((w) => void (w.transportation.accessibility = e.target.value || undefined))} />
        </div>
        <ListEditor
          items={draft.transportation.shuttles}
          noun="shuttle"
          itemLabel={(r) => `${timePart(r.pickupTime)} · ${r.pickupLocation || 'New shuttle'}`}
          onChange={(shuttles) => update((w) => void (w.transportation.shuttles = shuttles))}
          create={(): ShuttleRun => ({ id: createId('shuttle'), pickupLocation: '', pickupTime: draft.ceremony.arrivalTime ?? draft.ceremony.start, returnTime: draft.reception.end })}
          render={(r, set) => (
            <div className={styles.formGrid}>
              <TextField label="Pickup location" className={styles.full} value={r.pickupLocation} onChange={(e) => set({ ...r, pickupLocation: e.target.value })} />
              <TextField label="Pickup time" type="time" value={timePart(r.pickupTime)} onChange={(e) => e.target.value && set({ ...r, pickupTime: withTime(r.pickupTime, e.target.value, tz) })} />
              <TextField
                label="Return time"
                type="time"
                value={timePart(r.returnTime)}
                onChange={(e) => {
                  if (!e.target.value) return;
                  // A return before the pickup time means after midnight.
                  const sameDay = withDate(withTime(r.returnTime, e.target.value, tz), datePart(r.pickupTime), tz);
                  set({ ...r, returnTime: e.target.value < timePart(r.pickupTime) ? shiftDays(sameDay, 1, tz) : sameDay });
                }}
              />
              <TextField label="Note" optional className={styles.full} value={r.note ?? ''} onChange={(e) => set({ ...r, note: e.target.value || undefined })} />
            </div>
          )}
        />
      </div>
    ),
    registry: (
      <div className={s.stack}>
        <TextArea label="Registry note" rows={3} value={draft.registryNote} onChange={(e) => update((w) => void (w.registryNote = e.target.value))} />
        <ListEditor
          items={draft.registry}
          noun="registry"
          itemLabel={(r) => r.name || 'Untitled'}
          onChange={(registry) => update((w) => void (w.registry = registry))}
          create={() => ({ id: createId('registry'), kind: 'store' as RegistryKind, name: '', description: '', url: 'https://' })}
          render={(r, set) => (
            <div className={styles.formGrid}>
              <TextField label="Name" value={r.name} onChange={(e) => set({ ...r, name: e.target.value })} />
              <SelectField
                label="Type"
                value={r.kind}
                options={[
                  { value: 'store', label: 'Store registry' },
                  { value: 'honeymoon', label: 'Honeymoon fund' },
                  { value: 'charity', label: 'Charity' },
                ]}
                onChange={(e) => set({ ...r, kind: e.target.value as RegistryKind })}
              />
              <TextArea label="Description" className={styles.full} rows={2} value={r.description} onChange={(e) => set({ ...r, description: e.target.value })} />
              <TextField label="Link" type="url" className={styles.full} value={r.url} onChange={(e) => set({ ...r, url: e.target.value })} />
            </div>
          )}
        />
      </div>
    ),
    party: (
      <ListEditor
        items={draft.weddingParty}
        noun="person"
        itemLabel={(p) => `${p.name || 'Unnamed'} · ${p.role}`}
        onChange={(weddingParty) => update((w) => void (w.weddingParty = weddingParty))}
        create={(): WeddingPartyMember => ({ id: createId('party'), name: '', role: 'Bridesmaid' as const, group: 'bridesmaids' as const })}
        render={(p, set) => (
          <div className={styles.formGrid}>
            <TextField label="Name" value={p.name} onChange={(e) => set({ ...p, name: e.target.value })} />
            <SelectField label="Role" value={p.role} options={PARTY_ROLES.map((r) => ({ value: r, label: r }))} onChange={(e) => set({ ...p, role: e.target.value as WeddingPartyMember['role'] })} />
            <SelectField label="Group" value={p.group} options={PARTY_GROUPS} onChange={(e) => set({ ...p, group: e.target.value as WeddingPartyMember['group'] })} />
            <TextArea label="A line about them" optional className={styles.full} rows={2} value={p.description ?? ''} onChange={(e) => set({ ...p, description: e.target.value || undefined })} limit={200} />
          </div>
        )}
      />
    ),
    faq: (
      <ListEditor
        items={draft.faq}
        noun="question"
        itemLabel={(f) => f.question || 'New question'}
        onChange={(faq) => update((w) => void (w.faq = faq))}
        create={() => ({ id: createId('faq'), question: '', answer: '' })}
        render={(f, set) => (
          <div className={styles.formGrid}>
            <TextField label="Question" className={styles.full} value={f.question} onChange={(e) => set({ ...f, question: e.target.value })} />
            <TextArea label="Answer" className={styles.full} rows={3} value={f.answer} onChange={(e) => set({ ...f, answer: e.target.value })} limit={800} />
          </div>
        )}
      />
    ),
    contact: (
      <div className={s.stack}>
        <fieldset className={s.group}>
          <legend>Questions go to</legend>
          <div className={styles.formGrid}>
            <TextField label="Name" value={draft.contact.name} onChange={(e) => update((w) => void (w.contact.name = e.target.value))} />
            <TextField label="Role" value={draft.contact.role} onChange={(e) => update((w) => void (w.contact.role = e.target.value))} />
            <TextField label="Email" type="email" value={draft.contact.email} onChange={(e) => update((w) => void (w.contact.email = e.target.value))} />
            <TextField label="Phone" optional type="tel" value={draft.contact.phone ?? ''} onChange={(e) => update((w) => void (w.contact.phone = e.target.value || undefined))} />
            <TextField label="Availability" optional className={styles.full} value={draft.contact.availability ?? ''} onChange={(e) => update((w) => void (w.contact.availability = e.target.value || undefined))} />
          </div>
        </fieldset>
        <fieldset className={s.group}>
          <legend>Music</legend>
          <div className={styles.formGrid}>
            <TextField label="Song title" value={draft.music.title} onChange={(e) => update((w) => void (w.music.title = e.target.value))} />
            <TextField label="Artist" value={draft.music.artist} onChange={(e) => update((w) => void (w.music.artist = e.target.value))} />
            <TextField label="Licence note" className={styles.full} value={draft.music.licenseNote} onChange={(e) => update((w) => void (w.music.licenseNote = e.target.value))} />
          </div>
          <p className={styles.muted}>
            {isDemoRuntime && appConfig.demoMode
              ? 'The demo audio file is configured in wedding.config.ts. Only use a recording you have permission to play.'
              : 'Only use a recording you have permission to play. Audio file updates are managed through your studio coordinator.'}
          </p>
        </fieldset>
      </div>
    ),
    rsvp: (
      <div className={styles.formGrid}>
        <TextField
          label="RSVP deadline"
          type="date"
          value={datePart(draft.rsvp.deadline)}
          onChange={(e) => e.target.value && update((w) => void (w.rsvp.deadline = zonedIso(e.target.value, timePart(w.rsvp.deadline), tz)))}
        />
        <TextField label="Deadline time" type="time" value={timePart(draft.rsvp.deadline)} onChange={(e) => e.target.value && update((w) => void (w.rsvp.deadline = withTime(w.rsvp.deadline, e.target.value, tz)))} />
        <TextField
          label="Guests can edit until"
          type="date"
          value={datePart(draft.rsvp.editableUntil)}
          onChange={(e) => e.target.value && update((w) => void (w.rsvp.editableUntil = zonedIso(e.target.value, timePart(w.rsvp.editableUntil), tz)))}
        />
        <TextField label="Editing closes at" type="time" value={timePart(draft.rsvp.editableUntil)} onChange={(e) => e.target.value && update((w) => void (w.rsvp.editableUntil = withTime(w.rsvp.editableUntil, e.target.value, tz)))} />
        <TextField
          label="Guest capacity"
          type="number"
          min={1}
          max={5000}
          optional
          hint="Optional planning cap for your guest list (1–5,000)."
          value={draft.settings?.guestCapacity != null ? String(draft.settings.guestCapacity) : ''}
          onChange={(e) => {
            const raw = e.target.value.trim();
            update((w) => {
              if (!w.settings) {
                w.settings = { isPublic: false, guestCapacity: null, replyToEmail: null, retentionDaysAfterWedding: 180, version: 1 };
              }
              w.settings.guestCapacity = raw === '' ? null : Number(raw);
            });
          }}
        />
        <p className={styles.full} style={{ fontSize: '0.85rem' }}>
          Guests will see: “Kindly reply by {formatLongDate(draft.rsvp.deadline, tz)}.” The server enforces the deadline, not the browser.
        </p>
      </div>
    ),
  };

  return (
    <>
      {showErrors && errors.length > 0 && (
        <div className={styles.dangerNotice} role="alert">
          <Icon name="alert" size={18} />
          <div>
            <p>
              <strong>Fix {errors.length === 1 ? 'this' : `these ${errors.length} things`} before saving:</strong>
            </p>
            <ul className={s.errorList}>
              {errors.map((e, i) => (
                <li key={i}>
                  <button type="button" className={styles.cardLink} onClick={() => setSection(e.section)}>
                    {SECTIONS.find((x) => x.id === e.section)?.label}
                  </button>
                  : {e.message}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div className={s.layout}>
        <nav className={s.nav} aria-label="Website sections">
          <label className="visually-hidden" htmlFor="section-select">
            Section
          </label>
          <select id="section-select" className={`${styles.select} ${s.navSelect}`} value={section} onChange={(e) => setSection(e.target.value as SectionId)}>
            {SECTIONS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
                {showErrors && sectionErrors(x.id) ? ' (needs attention)' : ''}
              </option>
            ))}
          </select>
          <ul className={s.navList}>
            {SECTIONS.map((x) => (
              <li key={x.id}>
                <button type="button" className={s.navButton} aria-current={section === x.id ? 'true' : undefined} onClick={() => setSection(x.id)}>
                  {x.label}
                  {showErrors && sectionErrors(x.id) > 0 && (
                    <span className={s.navError}>
                      <Icon name="alert" size={13} />
                      <span className="visually-hidden">needs attention</span>
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <section className={`${styles.card} ${s.panel}`} aria-labelledby="panel-title">
          <h2 id="panel-title" className={styles.cardTitle}>
            {SECTIONS.find((x) => x.id === section)?.label}
          </h2>
          {panels[section]}
        </section>
      </div>

      <div className={s.saveBar} data-dirty={dirty || undefined} role="region" aria-label="Save changes">
        <p aria-live="polite">{dirty ? (previewing ? 'Unsaved changes (currently previewing)' : 'Unsaved changes') : 'All changes saved'}</p>
        <div className={s.saveActions}>
          <Button look="app" size="sm" variant="ghost" disabled={!dirty} onClick={() => setDiscarding(true)}>
            Discard
          </Button>
          <Button look="app" size="sm" variant="secondary" icon="eye" onClick={preview}>
            Preview<span className={s.long}> site</span>
          </Button>
          <Button look="app" size="sm" icon="check" loading={saving} disabled={!dirty} onClick={save}>
            Save<span className={s.long}> & publish</span>
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={discarding}
        title="Discard your changes?"
        confirmLabel="Discard changes"
        onClose={() => setDiscarding(false)}
        onConfirm={() => {
          setPreview(null);
          setDraft(structuredClone(saved));
          setShowErrors(false);
        }}
      >
        Everything you edited since the last save will be lost.
      </ConfirmDialog>
    </>
  );
}

interface ListEditorProps<T extends { id: string }> {
  items: T[];
  noun: string;
  itemLabel: (item: T) => string;
  onChange: (items: T[]) => void;
  create: () => T;
  render: (item: T, set: (next: T) => void) => ReactNode;
  canRemove?: (item: T) => boolean;
  removeHint?: string;
  compact?: boolean;
  footnote?: string;
}

/** Add / remove / reorder editor for repeated content (FAQ, hotels, timeline…). */
function ListEditor<T extends { id: string }>({ items, noun, itemLabel, onChange, create, render, canRemove, removeHint, compact, footnote }: ListEditorProps<T>) {
  const [open, setOpen] = useState<string | null>(null);
  const set = (i: number, next: T) => onChange(items.map((x, j) => (j === i ? next : x)));
  const move = (i: number, dir: -1 | 1) => {
    const next = [...items];
    const [item] = next.splice(i, 1);
    next.splice(i + dir, 0, item!);
    onChange(next);
  };
  return (
    <div className={s.list} data-compact={compact || undefined}>
      {items.length === 0 && <p className={styles.muted}>No {noun}s yet.</p>}
      <ol className={s.items}>
        {items.map((item, i) => {
          const key = `${item.id}-${i}`;
          const expanded = compact || open === key || items.length === 1;
          const removable = canRemove ? canRemove(item) : true;
          return (
            <li key={key} className={s.item}>
              <div className={s.itemHead}>
                {compact ? (
                  <span className={s.itemTitle}>{itemLabel(item)}</span>
                ) : (
                  <button type="button" className={s.itemToggle} aria-expanded={expanded} onClick={() => setOpen(open === key ? null : key)}>
                    <Icon name="chevronDown" size={16} />
                    <span className={s.itemTitle}>{itemLabel(item)}</span>
                  </button>
                )}
                <div className={styles.rowActions}>
                  <button type="button" className={styles.actionButton} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${itemLabel(item)} up`} title="Move up">
                    <Icon name="chevronDown" size={16} style={{ transform: 'rotate(180deg)' }} />
                  </button>
                  <button type="button" className={styles.actionButton} disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${itemLabel(item)} down`} title="Move down">
                    <Icon name="chevronDown" size={16} />
                  </button>
                  <button
                    type="button"
                    className={styles.actionButton}
                    disabled={!removable}
                    onClick={() => onChange(items.filter((_, j) => j !== i))}
                    aria-label={`Remove ${itemLabel(item)}`}
                    title={removable ? 'Remove' : removeHint}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </div>
              {expanded && <div className={s.itemBody}>{render(item, (next) => set(i, next))}</div>}
            </li>
          );
        })}
      </ol>
      <div>
        <Button
          look="app"
          variant="secondary"
          size="sm"
          icon="plus"
          onClick={() => {
            const item = create();
            onChange([...items, item]);
            setOpen(`${item.id}-${items.length}`);
          }}
        >
          Add {noun}
        </Button>
      </div>
      {footnote && <p className={styles.muted}>{footnote}</p>}
    </div>
  );
}
