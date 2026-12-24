import { renderReminder } from '@/domain/emailTemplates';
import type { EmailRecord, ReminderKind } from '@/types';
import { clock } from '@/utils/clock';
import { createId } from '@/utils/ids';
import type { EmailPreview, EmailService, ReminderFilter } from '../contracts';
import { ServiceError } from '../errors';
import { getDb, mutate } from './db';
import { clone, simulateRequest } from './network';
import { rsvpForHousehold } from './queries';
import { actorFromSession, requireSession } from './session';

/**
 * MOCK email service.
 * ─────────────────────────────────────────────────────────────
 * NO EMAIL IS EVER SENT in Phase 1. "Send" produces an EmailRecord with
 * status `simulated` so the workflow can be demonstrated end to end.
 * Phase 2: implement EmailService against the transactional provider
 * (queue + webhooks for delivered/bounced → EmailRecord.status).
 */
function recipients(filter: ReminderFilter) {
  const db = getDb();
  return db.invitations
    .filter((inv) => !inv.id.startsWith('inv-demo-'))
    .filter((inv) => {
      const rsvp = rsvpForHousehold(db, inv.householdId);
      switch (filter.audience) {
        case 'pending':
          return !rsvp;
        case 'attending':
          return !!rsvp?.responses.some((r) => r.attending);
        case 'not_opened':
          return !inv.openedAt;
        default:
          return true;
      }
    })
    .map((inv) => {
      const household = db.households.find((h) => h.id === inv.householdId)!;
      const primary = db.guests.find((g) => g.householdId === household.id && g.isPrimary && !g.archived);
      return { householdId: household.id, name: household.name, email: primary?.email ?? '' };
    })
    .filter((r) => r.email);
}

export const mockEmailService: EmailService = {
  async previewReminder(kind: ReminderKind, filter: ReminderFilter): Promise<EmailPreview> {
    await simulateRequest(150, 300);
    requireSession();
    return { kind, ...renderReminder(kind, getDb().wedding), recipients: recipients(filter) };
  },

  async sendReminder(kind: ReminderKind, filter: ReminderFilter): Promise<EmailRecord> {
    await simulateRequest(500, 900);
    const session = requireSession('communications.send');
    const list = recipients(filter);
    if (!list.length) throw new ServiceError('VALIDATION', 'No recipients match this filter.');
    return mutate((db) => {
      const now = new Date(clock.now()).toISOString();
      const record: EmailRecord = {
        id: createId('email'),
        kind,
        subject: renderReminder(kind, db.wedding).subject,
        recipientCount: list.length,
        householdIds: list.map((r) => r.householdId),
        status: 'simulated',
        createdAt: now,
        createdBy: session.user.name,
      };
      db.emails.unshift(record);
      for (const r of list)
        db.audit.push({ id: createId('evt'), type: 'reminder.sent', at: now, actor: actorFromSession(session), householdId: r.householdId, summary: `${record.subject} (simulated — not delivered)` });
      return clone(record);
    });
  },

  async sendTest(kind: ReminderKind, toEmail: string): Promise<EmailRecord> {
    await simulateRequest(300, 600);
    const session = requireSession('communications.send');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail)) throw new ServiceError('VALIDATION', 'Enter a valid email address.', { email: 'Enter a valid email address.' });
    return mutate((db) => {
      const record: EmailRecord = {
        id: createId('email'),
        kind: 'test',
        subject: `[Test] ${renderReminder(kind, db.wedding).subject}`,
        recipientCount: 1,
        householdIds: [],
        status: 'simulated',
        createdAt: new Date(clock.now()).toISOString(),
        createdBy: session.user.name,
      };
      db.emails.unshift(record);
      return clone(record);
    });
  },

  async listHistory(): Promise<EmailRecord[]> {
    await simulateRequest(150, 300);
    requireSession();
    return clone(getDb().emails);
  },

  isDeliveryConfigured: () => false,
};
