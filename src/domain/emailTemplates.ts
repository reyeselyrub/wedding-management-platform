import type { ReminderKind, Wedding } from '@/types';
import { coupleNames, formatDate, formatLongDate, formatTime } from '@/utils/format';

export const REMINDER_LABELS: Record<ReminderKind, string> = {
  invitation: 'Invitation reminder',
  rsvp_deadline: 'RSVP deadline reminder',
  wedding_week: 'Wedding-week reminder',
  announcement: 'General announcement',
};

export const REMINDER_DESCRIPTIONS: Record<ReminderKind, string> = {
  invitation: 'A gentle nudge for guests who have not opened their invitation.',
  rsvp_deadline: 'Sent to households who have not replied, ahead of the deadline.',
  wedding_week: 'Practical details for everyone attending — times, travel, weather.',
  announcement: 'Share schedule updates, shuttle timings, or personal notes with your guests.',
};

/**
 * Render a reminder from wedding data. `{{salutation}}` and `{{invitationLink}}`
 * are merge fields the email provider fills per recipient (Phase 2).
 */
export function renderReminder(kind: ReminderKind, w: Wedding): { subject: string; body: string } {
  const names = coupleNames(w.couple);
  const date = formatLongDate(w.ceremony.start, w.timeZone);
  const deadline = formatDate(w.rsvp.deadline, w.timeZone);
  switch (kind) {
    case 'invitation':
      return {
        subject: `${names} — your invitation is waiting`,
        body: `Dear {{salutation}},\n\nWe sent you an invitation to our wedding on ${date} in ${w.location.city}, and wanted to make sure it reached you.\n\nYou can open it here: {{invitationLink}}\n\nWith love,\n${names}`,
      };
    case 'rsvp_deadline':
      return {
        subject: `A gentle reminder to RSVP by ${deadline}`,
        body: `Dear {{salutation}},\n\nWe are finalising numbers for our wedding and would love to know if you can join us. Please reply by ${deadline}.\n\nRSVP here: {{invitationLink}}\n\nIf anything is unclear, ${w.contact.name} (${w.contact.role.toLowerCase()}) is happy to help.\n\nWith love,\n${names}`,
      };
    case 'wedding_week':
      return {
        subject: `This week: ${names} in ${w.location.city}`,
        body: `Dear {{salutation}},\n\nWe can't wait to see you on ${date}.\n\n• Arrive from ${formatTime(w.ceremony.arrivalTime ?? w.ceremony.start, w.timeZone)} — the ceremony begins at ${formatTime(w.ceremony.start, w.timeZone)}.\n• Dress code: ${w.dressCode.name}.\n• Shuttles: ${w.transportation.shuttles.map((s) => `${s.pickupLocation} at ${formatTime(s.pickupTime, w.timeZone)}`).join('; ')}.\n\nAll the details: {{invitationLink}}\n\nSee you very soon,\n${names}`,
      };
    case 'announcement':
      return {
        subject: `A note from ${names}`,
        body: `Dear {{salutation}},\n\nWe wanted to share an update ahead of our celebration on ${date} in ${w.location.city}.\n\nAll details remain available via your personal invitation: {{invitationLink}}\n\nWarmly,\n${names}`,
      };
  }
}
