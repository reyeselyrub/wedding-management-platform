import type { AuditEvent, Invitation, InvitationContext, InvitationRow } from '@/types';
import { clock } from '@/utils/clock';
import { createId, createInvitationToken } from '@/utils/ids';
import type { BulkCreateInvitationsResult, InvitationService, RetrievedInvitationLink } from '../contracts';
import { ServiceError } from '../errors';
import { getDb, mutate } from './db';
import { clone, simulateRequest } from './network';
import { buildInvitationContext, needsFollowUp, rsvpForHousehold } from './queries';
import { actorFromSession, requireSession } from './session';

function findByToken(token: string) {
  // Phase 2: the server hashes the presented token and looks up the hash.
  return getDb().invitations.find((i) => i.token === token || (i.demoAlias && i.demoAlias === token));
}

export const mockInvitationService: InvitationService = {
  async resolveToken(token: string): Promise<InvitationContext> {
    await simulateRequest(300, 700);
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(token)) throw new ServiceError('NOT_FOUND', 'This invitation link is not valid.');
    const inv = findByToken(token);
    if (!inv) throw new ServiceError('NOT_FOUND', 'We couldn’t find this invitation.');
    if (inv.revokedAt) throw new ServiceError('REVOKED', 'This invitation link is no longer active.');
    if (new Date(inv.expiresAt).getTime() < clock.now()) throw new ServiceError('EXPIRED', 'This invitation link has expired.');
    return buildInvitationContext(getDb(), inv);
  },

  async markOpened(token: string): Promise<void> {
    const inv = findByToken(token);
    if (!inv || inv.openedAt || inv.id.startsWith('inv-demo-')) return;
    mutate((db) => {
      const target = db.invitations.find((i) => i.id === inv.id)!;
      target.openedAt = new Date(clock.now()).toISOString();
      if (target.status === 'sent' || target.status === 'not_sent' || target.status === 'delivery_failed') target.status = 'opened';
      const primary = db.guests.find((g) => g.householdId === target.householdId && g.isPrimary);
      db.audit.push({
        id: createId('evt'),
        type: 'invitation.opened',
        at: target.openedAt,
        actor: { kind: 'guest', id: primary?.id, name: primary ? `${primary.firstName} ${primary.lastName}` : 'Guest' },
        householdId: target.householdId,
        invitationId: target.id,
        summary: 'Invitation opened',
      });
    });
  },

  async listInvitations(options?: { includeInactive?: boolean }): Promise<InvitationRow[]> {
    await simulateRequest();
    requireSession();
    const db = getDb();
    const includeInactive = options?.includeInactive === true;
    return db.invitations
      .filter((i) => !i.id.startsWith('inv-demo-') && (includeInactive || !i.revokedAt))
      .map((invitation) => {
        const household = db.households.find((h) => h.id === invitation.householdId)!;
        const members = db.guests.filter((g) => g.householdId === household.id && !g.archived && !g.plusOneOf);
        return {
          invitation: clone(invitation),
          household: clone(household),
          primaryGuest: clone(members.find((g) => g.isPrimary) ?? members[0]!),
          guestCount: members.length,
          rsvp: clone(rsvpForHousehold(db, household.id) ?? null),
          link: this.invitationUrl(invitation.token),
          needsFollowUp: needsFollowUp(db, invitation),
        };
      })
      .filter((row) => row.primaryGuest);
  },

  async createInvitation(input: { householdId: string; expiresAt?: string }): Promise<Invitation> {
    await simulateRequest();
    const session = requireSession('guests.manage');
    return mutate((db) => {
      const hh = db.households.find((h) => h.id === input.householdId);
      if (!hh) throw new ServiceError('NOT_FOUND', 'Household not found.');
      if (db.invitations.some((i) => i.householdId === input.householdId && !i.revokedAt && !i.id.startsWith('inv-demo-'))) {
        throw new ServiceError('CONFLICT', 'This household already has an active invitation.');
      }
      const nowIso = new Date(clock.now()).toISOString();
      const inv: Invitation = {
        id: createId('inv'),
        householdId: hh.id,
        token: createInvitationToken(),
        status: 'not_sent',
        expiresAt: input.expiresAt ?? db.wedding.reception.end,
        createdAt: nowIso,
      };
      db.invitations.push(inv);
      db.audit.push({
        id: createId('evt'),
        type: 'invitation.created',
        at: nowIso,
        actor: actorFromSession(session),
        householdId: hh.id,
        invitationId: inv.id,
        summary: `Generated invitation for ${hh.name}`,
      });
      return clone(inv);
    });
  },

  async bulkCreateInvitations(input: { householdIds: string[]; expiresAt?: string }): Promise<BulkCreateInvitationsResult> {
    await simulateRequest();
    requireSession('guests.manage');
    let createdCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const results: BulkCreateInvitationsResult['results'] = [];
    for (const householdId of Array.from(new Set(input.householdIds))) {
      try {
        const created = await this.createInvitation({ householdId, expiresAt: input.expiresAt });
        createdCount += 1;
        results.push({ householdId, status: 'created', invitationId: created.id });
      } catch (e) {
        if (e instanceof ServiceError && e.code === 'CONFLICT') {
          skippedCount += 1;
          results.push({ householdId, status: 'skipped', reason: e.message });
        } else {
          failedCount += 1;
          results.push({ householdId, status: 'failed', reason: e instanceof Error ? e.message : 'Failed' });
        }
      }
    }
    return { createdCount, skippedCount, failedCount, results };
  },

  async retrieveInvitationLink(invitationId: string): Promise<RetrievedInvitationLink> {
    await simulateRequest();
    const session = requireSession();
    if (!session.permissions.includes('guests.manage') && !session.permissions.includes('communications.send')) {
      throw new ServiceError('FORBIDDEN', 'Your role is not authorized to retrieve usable invitation links.');
    }
    const inv = getDb().invitations.find((i) => i.id === invitationId);
    if (!inv) throw new ServiceError('NOT_FOUND', 'Invitation not found.');
    if (inv.revokedAt) throw new ServiceError('CONFLICT', 'This invitation has been revoked.');
    return {
      invitationId: inv.id,
      householdId: inv.householdId,
      url: this.invitationUrl(inv.token),
      expiresAt: inv.expiresAt,
    };
  },

  async revokeInvitation(invitationId: string, reason?: string): Promise<void> {
    await simulateRequest();
    const session = requireSession('guests.manage');
    mutate((db) => {
      const inv = db.invitations.find((i) => i.id === invitationId);
      if (!inv) throw new ServiceError('NOT_FOUND', 'Invitation not found.');
      const nowIso = new Date(clock.now()).toISOString();
      inv.revokedAt = nowIso;
      inv.revokedReason = reason ?? 'Revoked by team';
      inv.status = 'revoked';
      db.audit.push({
        id: createId('evt'),
        type: 'invitation.revoked',
        at: nowIso,
        actor: actorFromSession(session),
        householdId: inv.householdId,
        invitationId: inv.id,
        summary: 'Revoked invitation link',
      });
    });
  },

  async rotateInvitation(
    invitationId: string,
    options?: { reason?: string; expiresAt?: string },
  ): Promise<{ previousInvitationId: string; invitation: Invitation }> {
    await simulateRequest();
    const session = requireSession('guests.manage');
    return mutate((db) => {
      const oldInv = db.invitations.find((i) => i.id === invitationId);
      if (!oldInv) throw new ServiceError('NOT_FOUND', 'Invitation not found.');
      const nowIso = new Date(clock.now()).toISOString();
      const nextInv: Invitation = {
        id: createId('inv'),
        householdId: oldInv.householdId,
        token: createInvitationToken(),
        status: 'not_sent',
        expiresAt: options?.expiresAt ?? oldInv.expiresAt,
        createdAt: nowIso,
      };
      oldInv.revokedAt = nowIso;
      oldInv.revokedReason = options?.reason ?? 'Replaced by team';
      oldInv.status = 'replaced';
      oldInv.replacedByInvitationId = nextInv.id;
      db.invitations.push(nextInv);
      db.audit.push({
        id: createId('evt'),
        type: 'invitation.rotated',
        at: nowIso,
        actor: actorFromSession(session),
        householdId: oldInv.householdId,
        invitationId: nextInv.id,
        summary: 'Replaced invitation link',
      });
      return { previousInvitationId: oldInv.id, invitation: clone(nextInv) };
    });
  },

  async getInvitationHistory(invitationId: string): Promise<AuditEvent[]> {
    await simulateRequest();
    requireSession();
    const db = getDb();
    const inv = db.invitations.find((i) => i.id === invitationId);
    if (!inv) throw new ServiceError('NOT_FOUND', 'Invitation not found.');
    return clone(
      db.audit
        .filter((e) => e.invitationId === inv.id || e.householdId === inv.householdId)
        .sort((a, b) => b.at.localeCompare(a.at)),
    );
  },

  async resendInvitation(invitationId: string): Promise<AuditEvent> {
    await simulateRequest();
    const session = requireSession('communications.send');
    return mutate((db) => {
      const inv = db.invitations.find((i) => i.id === invitationId);
      if (!inv) throw new ServiceError('NOT_FOUND', 'Invitation not found.');
      const nowIso = new Date(clock.now()).toISOString();
      if (inv.status === 'not_sent' || inv.status === 'delivery_failed') {
        inv.status = 'sent';
        inv.sentAt = nowIso;
      }
      inv.lastReminderAt = nowIso;
      const event: AuditEvent = {
        id: createId('evt'),
        type: 'invitation.resent',
        at: nowIso,
        actor: actorFromSession(session),
        householdId: inv.householdId,
        invitationId: inv.id,
        summary: 'Invitation resend requested (demo — no email sent)',
      };
      db.audit.push(event);
      return clone(event);
    });
  },

  invitationUrl(token: string) {
    return `${window.location.origin}/invite/${encodeURIComponent(token)}`;
  },
};
