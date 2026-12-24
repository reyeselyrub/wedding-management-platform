import { mealsOfferedTo } from '@/domain/meals';
import { validateSubmission } from '@/domain/rsvpValidation';
import type { Guest, RSVP, RsvpSubmission } from '@/types';
import { clock } from '@/utils/clock';
import { createId } from '@/utils/ids';
import type { RsvpService } from '../contracts';
import { ServiceError } from '../errors';
import { getDb, mutate } from './db';
import { clone, simulateRequest } from './network';
import { buildInvitationContext, rsvpForHousehold } from './queries';
import { requireSession } from './session';

export const mockRsvpService: RsvpService = {
  async submitRsvp(token: string | null, submission: RsvpSubmission): Promise<RSVP> {
    await simulateRequest(700, 1300);
    if (!token) throw new ServiceError('NOT_FOUND', 'We couldn’t find this invitation.');
    const db = getDb();
    const inv = db.invitations.find((i) => i.token === token || i.demoAlias === token);
    if (!inv) throw new ServiceError('NOT_FOUND', 'We couldn’t find this invitation.');
    if (inv.revokedAt) throw new ServiceError('REVOKED', 'This invitation link is no longer active.');
    if (new Date(inv.expiresAt).getTime() < clock.now()) throw new ServiceError('EXPIRED', 'This invitation link has expired.');

    const ctx = buildInvitationContext(db, inv);
    const existing = rsvpForHousehold(db, inv.householdId);
    if (!ctx.rsvpOpen && !existing) throw new ServiceError('DEADLINE_PASSED', 'The RSVP deadline has passed. Please contact our coordinator.');
    if (existing && !ctx.canEdit) throw new ServiceError('DEADLINE_PASSED', 'Responses can no longer be changed online. Please contact our coordinator.');

    // Server-side validation — never trust the client.
    // Only active menu options, plus any option this household had already chosen.
    const errors = validateSubmission(submission, ctx, mealsOfferedTo(db.wedding.meals, existing), db.wedding.rsvp);
    if (Object.keys(errors).length) throw new ServiceError('VALIDATION', 'Some details need another look.', errors);

    return mutate((d) => {
      const now = new Date(clock.now()).toISOString();
      const household = d.households.find((h) => h.id === inv.householdId)!;
      const primary = d.guests.find((g) => g.householdId === household.id && g.isPrimary)!;
      const actor = { kind: 'guest' as const, id: primary.id, name: `${primary.firstName} ${primary.lastName}` };

      // Plus-one guest record: create, update or remove.
      let plusOne = submission.plusOne ? { ...submission.plusOne } : null;
      const existingPlus = d.guests.find((g) => g.householdId === household.id && g.plusOneOf);
      if (plusOne) {
        const [first, ...rest] = plusOne.fullName.split(' ');
        if (existingPlus) {
          existingPlus.firstName = first ?? '';
          existingPlus.lastName = rest.join(' ');
          plusOne.guestId = existingPlus.id;
        } else {
          const g: Guest = {
            id: createId('guest'),
            householdId: household.id,
            firstName: first ?? '',
            lastName: rest.join(' '),
            ageGroup: 'adult',
            isPrimary: false,
            plusOneOf: primary.id,
            archived: false,
            createdAt: now,
          };
          d.guests.push(g);
          plusOne.guestId = g.id;
        }
      } else if (existingPlus) {
        d.guests = d.guests.filter((g) => g.id !== existingPlus.id);
        d.seats = d.seats.filter((s) => s.guestId !== existingPlus.id);
        plusOne = null;
      }

      // Declined guests lose their seat assignment.
      for (const r of submission.responses) if (!r.attending) d.seats = d.seats.filter((s) => s.guestId !== r.guestId);

      const record: RSVP = {
        id: existing?.id ?? createId('rsvp'),
        invitationId: inv.id,
        householdId: household.id,
        responses: submission.responses,
        plusOne,
        song: submission.song,
        message: submission.message,
        submittedAt: existing?.submittedAt ?? now,
        updatedAt: now,
        revision: (existing?.revision ?? 0) + 1,
      };
      d.rsvps = [...d.rsvps.filter((r) => r.householdId !== household.id), record];

      // Song + message mirror tables (one per household, replaced on edit).
      d.songRequests = d.songRequests.filter((s) => s.householdId !== household.id);
      if (submission.song)
        d.songRequests.push({ id: createId('song'), householdId: household.id, requestedBy: actor.name, title: submission.song.title, artist: submission.song.artist, createdAt: now });
      d.messages = d.messages.filter((m) => m.householdId !== household.id);
      if (submission.message)
        d.messages.push({ id: createId('msg'), householdId: household.id, authorName: actor.name, body: submission.message, createdAt: now });

      const target = d.invitations.find((i) => i.id === inv.id)!;
      const attending = submission.responses.filter((r) => r.attending).length + (plusOne ? 1 : 0);
      target.status = attending > 0 ? 'rsvp_complete' : 'declined';
      target.openedAt ??= now;

      d.audit.push({
        id: createId('evt'),
        type: existing ? 'rsvp.updated' : 'rsvp.submitted',
        at: now,
        actor,
        householdId: household.id,
        invitationId: inv.id,
        summary: existing
          ? `RSVP changed — ${attending} attending`
          : attending
            ? `RSVP submitted — ${attending} attending`
            : 'RSVP submitted — unable to attend',
      });
      return clone(record);
    });
  },

  async listRsvps(): Promise<RSVP[]> {
    await simulateRequest();
    requireSession();
    return clone(getDb().rsvps);
  },
};
