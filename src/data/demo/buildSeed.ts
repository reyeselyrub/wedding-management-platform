import { weddingConfig } from '@/config/wedding.config';
import type { MockDatabase } from '@/services/mock/schema';
import type { AuditEvent, Guest, GuestMessage, Household, Invitation, RSVP, SeatAssignment, SongRequest, Table, User } from '@/types';
import { seededToken } from '@/utils/ids';
import { demoErrorTokens, SEND_DATE, seedHouseholds, seedTables } from './households.seed';

export const SCHEMA_VERSION = 4;

const DAY = 86_400_000;
const at = (day: number, hourOffset = 0) => new Date(new Date(SEND_DATE).getTime() + day * DAY + hourOffset * 3_600_000).toISOString();

const SYSTEM = { kind: 'system' as const, name: 'System' };

export const demoUsers: User[] = [
  { id: 'user-isabelle', name: 'Isabelle Castellano', email: 'isabelle@example.com', role: 'owner', status: 'active', lastActiveAt: at(24) },
  { id: 'user-alexander', name: 'Alexander Hartley', email: 'alexander@example.com', role: 'partner', status: 'active', lastActiveAt: at(22) },
  { id: 'user-chiara', name: 'Chiara Bellandi', email: 'chiara@example.com', role: 'planner', status: 'active', lastActiveAt: at(23) },
  { id: 'user-marco', name: 'Marco Ferri', email: 'marco@example.com', role: 'coordinator', status: 'active', lastActiveAt: at(15) },
  { id: 'user-lucia', name: 'Lucia Castellano', email: 'lucia.viewer@example.com', role: 'viewer', status: 'invited' },
];

/** Build the full demo database from the compact seed description. Deterministic. */
export function buildSeed(): MockDatabase {
  const households: Household[] = [];
  const guests: Guest[] = [];
  const invitations: Invitation[] = [];
  const rsvps: RSVP[] = [];
  const songRequests: SongRequest[] = [];
  const messages: GuestMessage[] = [];
  const seats: SeatAssignment[] = [];
  const audit: AuditEvent[] = [];
  const mealId = (m?: string) => (m ? `meal-${m}` : undefined);
  let eventSeq = 0;
  const log = (e: Omit<AuditEvent, 'id'>) => audit.push({ ...e, id: `evt-${String(++eventSeq).padStart(4, '0')}` });

  const tables: Table[] = seedTables.map((t) => ({ id: `table-${t.key}`, name: t.name, capacity: t.capacity, shape: t.shape, notes: t.notes }));

  for (const h of seedHouseholds) {
    const householdId = `hh-${h.key}`;
    const invitationId = `inv-${h.key}`;
    const memberGuests: Guest[] = h.members.map((m, i) => ({
      id: `guest-${h.key}-${i + 1}`,
      householdId,
      firstName: m.first,
      lastName: m.last,
      email: m.email,
      phone: m.phone,
      ageGroup: m.child ? 'child' : 'adult',
      isPrimary: i === 0,
      notes: m.notes,
      archived: false,
      createdAt: at(-10),
    }));
    guests.push(...memberGuests);
    const primary = memberGuests[0]!;

    households.push({
      id: householdId,
      name: h.name,
      salutation: h.salutation,
      seatsAllocated: h.members.length + (h.plusOne ? 1 : 0),
      plusOneAllowed: !!h.plusOne,
      tags: h.tags,
    });

    const inv: Invitation = {
      id: invitationId,
      householdId,
      token: seededToken(h.key),
      demoAlias: h.alias,
      status: h.invitation.status,
      sentAt: h.invitation.sentDay !== undefined ? at(h.invitation.sentDay) : undefined,
      openedAt: h.invitation.openedDay !== undefined ? at(h.invitation.openedDay, 5) : undefined,
      expiresAt: weddingConfig.reception.end,
    };
    invitations.push(inv);

    const actorGuest = { kind: 'guest' as const, id: primary.id, name: `${primary.firstName} ${primary.lastName}` };
    log({ type: 'invitation.created', at: at(-7), actor: { kind: 'user', id: 'user-isabelle', name: 'Isabelle Castellano' }, householdId, invitationId, summary: 'Invitation created' });
    if (h.invitation.sentDay !== undefined)
      log({ type: 'invitation.sent', at: at(h.invitation.sentDay), actor: SYSTEM, householdId, invitationId, summary: `Invitation sent to ${primary.email ?? 'primary contact'}` });
    if (h.invitation.failedDay !== undefined)
      log({ type: 'invitation.delivery_failed', at: at(h.invitation.failedDay, 1), actor: SYSTEM, householdId, invitationId, summary: 'Delivery failed — mailbox does not exist' });
    if (h.invitation.openedDay !== undefined)
      log({ type: 'invitation.opened', at: at(h.invitation.openedDay, 5), actor: actorGuest, householdId, invitationId, summary: 'Invitation opened' });

    // Plus-one guest record (only when named)
    let plusOneGuest: Guest | undefined;
    if (h.plusOne?.name) {
      const [first, ...rest] = h.plusOne.name.split(' ');
      plusOneGuest = {
        id: `guest-${h.key}-plus1`,
        householdId,
        firstName: first ?? '',
        lastName: rest.join(' '),
        ageGroup: 'adult',
        isPrimary: false,
        plusOneOf: primary.id,
        archived: false,
        createdAt: at(h.rsvp?.day ?? 0),
      };
      guests.push(plusOneGuest);
    }

    if (h.rsvp) {
      const submittedAt = at(h.rsvp.day, 7);
      const updatedAt = h.rsvp.updatedDay !== undefined ? at(h.rsvp.updatedDay, 3) : submittedAt;
      rsvps.push({
        id: `rsvp-${h.key}`,
        invitationId,
        householdId,
        responses: h.members.map((m, i) => ({
          guestId: memberGuests[i]!.id,
          attending: !!m.attending,
          ...(m.attending ? { mealOptionId: mealId(m.meal), dietaryRestrictions: m.dietary } : {}),
        })),
        plusOne: plusOneGuest
          ? { guestId: plusOneGuest.id, fullName: h.plusOne!.name!, mealOptionId: mealId(h.plusOne!.meal), dietaryRestrictions: h.plusOne!.dietary }
          : null,
        song: h.rsvp.song ? { title: h.rsvp.song[0], artist: h.rsvp.song[1] } : null,
        message: h.rsvp.message ?? '',
        submittedAt,
        updatedAt,
        revision: h.rsvp.updatedDay !== undefined ? 2 : 1,
      });
      const attendingCount = h.members.filter((m) => m.attending).length + (plusOneGuest ? 1 : 0);
      log({ type: 'rsvp.submitted', at: submittedAt, actor: actorGuest, householdId, invitationId, summary: attendingCount ? `RSVP submitted — ${attendingCount} attending` : 'RSVP submitted — unable to attend' });
      if (h.rsvp.updatedDay !== undefined)
        log({ type: 'rsvp.updated', at: updatedAt, actor: actorGuest, householdId, invitationId, summary: 'RSVP changed — meal selection updated' });
      if (h.rsvp.song) {
        const isApproved = songRequests.length < 2;
        songRequests.push({
          id: `song-${h.key}`,
          householdId,
          requestedBy: `${primary.firstName} ${primary.lastName}`,
          title: h.rsvp.song[0],
          artist: h.rsvp.song[1],
          createdAt: submittedAt,
          moderationStatus: isApproved ? 'approved' : 'pending',
          moderatedAt: isApproved ? at(h.rsvp.day + 2) : null,
        });
      }
      if (h.rsvp.message) {
        const isRead = messages.length < 2;
        messages.push({
          id: `msg-${h.key}`,
          householdId,
          authorName: h.salutation.includes('&') || h.members.length > 1 ? `${h.members.map((m) => m.first).join(' & ')} ${primary.lastName}` : `${primary.firstName} ${primary.lastName}`,
          body: h.rsvp.message,
          createdAt: submittedAt,
          readAt: isRead ? at(h.rsvp.day + 1) : null,
        });
      }
    }

    if (h.table) {
      const tableId = `table-${h.table}`;
      h.members.forEach((m, i) => m.attending && seats.push({ guestId: memberGuests[i]!.id, tableId }));
      if (plusOneGuest) seats.push({ guestId: plusOneGuest.id, tableId });
    }
  }

  // Follow-up reminder already sent to one pending household.
  log({ type: 'reminder.sent', at: at(14), actor: { kind: 'user', id: 'user-chiara', name: 'Chiara Bellandi' }, householdId: 'hh-hughes', invitationId: 'inv-hughes', summary: 'Gentle RSVP reminder (simulated in demo)' });
  log({ type: 'seating.updated', at: at(20), actor: { kind: 'user', id: 'user-isabelle', name: 'Isabelle Castellano' }, summary: 'Moved Eliza Vance to table Lemon' });
  log({ type: 'guest.updated', at: at(21), actor: { kind: 'user', id: 'user-chiara', name: 'Chiara Bellandi' }, householdId: 'hh-whitaker', summary: 'Added accessibility note for Dorothy Whitaker' });

  // Error-state demo invitations (not tied to a real household).
  invitations.push(
    { id: 'inv-demo-expired', householdId: 'hh-whitfield', token: seededToken('expired'), demoAlias: demoErrorTokens.expired, status: 'sent', expiresAt: at(-1) },
    { id: 'inv-demo-revoked', householdId: 'hh-whitfield', token: seededToken('revoked'), demoAlias: demoErrorTokens.revoked, status: 'sent', expiresAt: weddingConfig.reception.end, revokedAt: at(3) },
  );

  audit.sort((a, b) => a.at.localeCompare(b.at));

  return {
    schemaVersion: SCHEMA_VERSION,
    seededAt: new Date().toISOString(),
    wedding: structuredClone(weddingConfig),
    households,
    guests,
    invitations,
    rsvps,
    songRequests,
    messages,
    tables,
    seats,
    audit,
    emails: [
      {
        id: 'email-seed-reminder-1',
        kind: 'rsvp_deadline',
        subject: 'A gentle reminder to RSVP by April 30, 2027',
        recipientCount: 1,
        householdIds: ['hh-hughes'],
        status: 'simulated',
        createdAt: at(14),
        createdBy: 'Chiara Bellandi',
      },
      {
        id: 'email-seed-invites-1',
        kind: 'invitation',
        subject: 'Alexander & Isabelle — your invitation is waiting',
        recipientCount: 20,
        householdIds: households.slice(0, 20).map((h) => h.id),
        status: 'simulated',
        createdAt: at(0),
        createdBy: 'Isabelle Castellano',
      },
    ],
    users: demoUsers,
  };
}

/** Demo personas for the floating demo switcher. */
export const demoPersonas = seedHouseholds
  .filter((h) => h.alias && h.persona)
  .map((h) => ({ alias: h.alias!, label: h.salutation, description: h.persona! }));
