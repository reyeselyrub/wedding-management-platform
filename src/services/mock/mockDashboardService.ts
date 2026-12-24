import type { AuditEvent, DashboardOverview, DashboardTask, GuestMessage, MealSummary, SongModerationStatus, SongRequest } from '@/types';
import { clock } from '@/utils/clock';
import { formatDate, pluralize } from '@/utils/format';
import type { DashboardService } from '../contracts';
import { ServiceError } from '../errors';
import { getDb, mutate } from './db';
import { clone, simulateRequest } from './network';
import { buildGuestRows, computeMealSummary, computeStats, needsFollowUp } from './queries';
import { requireSession } from './session';

export const mockDashboardService: DashboardService = {
  async getOverview(): Promise<DashboardOverview> {
    await simulateRequest(400, 900);
    requireSession();
    const db = getDb();
    const stats = computeStats(db);
    const rows = buildGuestRows(db);
    const now = clock.now();
    const deadline = new Date(db.wedding.rsvp.deadline).getTime();
    const daysToDeadline = Math.ceil((deadline - now) / 86_400_000);

    const realInvitations = db.invitations.filter((i) => !i.id.startsWith('inv-demo-'));
    const followUps = realInvitations.filter((i) => needsFollowUp(db, i));
    const failed = realInvitations.filter((i) => i.status === 'delivery_failed');
    const notSent = realInvitations.filter((i) => i.status === 'not_sent');
    const unseated = rows.filter((r) => r.rsvpStatus === 'attending' && !r.tableId);
    const overCapacity = db.tables.filter((t) => db.seats.filter((s) => s.tableId === t.id).length > t.capacity);

    const tasks: DashboardTask[] = [];
    if (failed.length) tasks.push({ id: 'task-failed', title: `Fix ${pluralize(failed.length, 'bounced invitation')}`, detail: 'Delivery failed — check the email address and resend.', tone: 'urgent', href: '/dashboard/invitations?status=delivery_failed' });
    if (notSent.length) tasks.push({ id: 'task-not-sent', title: `Send ${pluralize(notSent.length, 'remaining invitation')}`, detail: 'Some households have not received their invitation yet.', tone: 'soon', href: '/dashboard/invitations?status=not_sent' });
    if (followUps.length) tasks.push({ id: 'task-follow-up', title: `Follow up with ${pluralize(followUps.length, 'household')}`, detail: 'Invited more than two weeks ago with no response.', tone: 'soon', href: '/dashboard/rsvps?filter=follow_up' });
    if (overCapacity.length) tasks.push({ id: 'task-capacity', title: `${pluralize(overCapacity.length, 'table')} over capacity`, detail: overCapacity.map((t) => t.name).join(', '), tone: 'urgent', href: '/dashboard/seating' });
    if (unseated.length) tasks.push({ id: 'task-seating', title: `Seat ${pluralize(unseated.length, 'confirmed guest')}`, detail: 'Attending guests without a table.', tone: 'info', href: '/dashboard/seating' });
    tasks.push({
      id: 'task-deadline',
      title: daysToDeadline >= 0 ? `RSVP deadline in ${pluralize(daysToDeadline, 'day')}` : 'RSVP deadline has passed',
      detail: `Responses close on ${formatDate(db.wedding.rsvp.deadline, db.wedding.timeZone)}. Schedule a reminder two weeks before.`,
      due: db.wedding.rsvp.deadline,
      tone: daysToDeadline < 21 ? 'urgent' : 'info',
      href: '/dashboard/communications',
    });

    const recentResponses = [...db.rsvps]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 6)
      .map((r) => ({
        householdId: r.householdId,
        householdName: db.households.find((h) => h.id === r.householdId)?.name ?? 'Household',
        at: r.updatedAt,
        attending: r.responses.filter((x) => x.attending).length + (r.plusOne ? 1 : 0),
        declined: r.responses.filter((x) => !x.attending).length,
      }));

    const mealSummary = computeMealSummary(db);
    const session = requireSession();
    const canViewPrivateMessages = session.permissions.includes('guests.manage');
    const activeSongs = db.songRequests.filter((s) => !s.archivedAt);
    const activeMessages = db.messages.filter((m) => !m.archivedAt);
    const attendingRows = rows.filter((r) => r.rsvpStatus === 'attending');
    const seatedAttending = attendingRows.filter((r) => Boolean(r.tableId)).length;
    const totalCapacity = db.tables.reduce((acc, t) => acc + t.capacity, 0);
    const occupiedSeats = db.seats.length;
    const safePct = (n: number, d: number) => (d > 0 ? Math.round(Math.min(1, n / d) * 100) : 0);

    return clone({
      stats,
      recentResponses,
      activity: [...db.audit].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10),
      tasks,
      analytics: {
        timeZone: db.wedding.timeZone,
        generatedAt: new Date(now).toISOString(),
        attendance: {
          invited: stats.invited,
          attending: stats.attending,
          declined: stats.declined,
          pending: stats.pending,
          confirmedPlusOnes: stats.plusOnes,
          responseRate: stats.responseRate,
          acceptanceRate: stats.attending + stats.declined > 0 ? stats.attending / (stats.attending + stats.declined) : 0,
          householdCompletionRate: stats.responseRate,
          byEvent: [],
        },
        invitations: {
          eligibleHouseholds: stats.householdsInvited,
          generated: realInvitations.length,
          notGenerated: Math.max(0, stats.householdsInvited - realInvitations.length),
          notSent: notSent.length,
          sent: realInvitations.filter((i) => Boolean(i.sentAt)).length,
          opened: realInvitations.filter((i) => Boolean(i.openedAt)).length,
          responded: stats.householdsResponded,
          deliveryFailed: failed.length,
          expired: db.invitations.filter((i) => i.id.startsWith('inv-demo-') && new Date(i.expiresAt).getTime() < now).length,
          revoked: db.invitations.filter((i) => Boolean(i.revokedAt)).length,
          replaced: 0,
        },
        meals: {
          confirmedAttendees: stats.attending,
          selected: stats.mealsSelected,
          missingSelections: mealSummary.missingSelections,
          archivedSelections: mealSummary.archivedSelectionsCount ?? 0,
          dietaryCount: mealSummary.dietary.length,
          completionRate: stats.attending > 0 ? stats.mealsSelected / stats.attending : 0,
          byOption: mealSummary.byOption,
        },
        seating: {
          confirmedAttendees: stats.attending,
          seatedAttendees: seatedAttending,
          unassignedAttendees: Math.max(0, stats.attending - seatedAttending),
          tableCount: db.tables.length,
          totalCapacity,
          occupiedSeats,
          remainingSeats: Math.max(0, totalCapacity - occupiedSeats),
          fullTablesCount: db.tables.filter((t) => db.seats.filter((s) => s.tableId === t.id).length >= t.capacity).length,
          overCapacityTablesCount: overCapacity.length,
          completionRate: stats.attending > 0 ? seatedAttending / stats.attending : 0,
        },
        songsAndMessages: {
          totalSongRequests: activeSongs.length,
          uniqueSongs: new Set(activeSongs.map((s) => `${s.title.toLowerCase()}|${s.artist.toLowerCase()}`)).size,
          approvedSongs: activeSongs.filter((s) => s.moderationStatus === 'approved').length,
          pendingSongs: activeSongs.filter((s) => !s.moderationStatus || s.moderationStatus === 'pending').length,
          rejectedSongs: activeSongs.filter((s) => s.moderationStatus === 'rejected').length,
          approvedPlaylistCount: activeSongs.filter((s) => s.moderationStatus === 'approved').length,
          messageCount: canViewPrivateMessages ? activeMessages.length : null,
          unreadMessageCount: canViewPrivateMessages ? activeMessages.filter((m) => !m.readAt).length : null,
          privateMessagesAuthorized: canViewPrivateMessages,
        },
        progress: {
          invitationsPreparedPct: safePct(realInvitations.length, stats.householdsInvited),
          rsvpCompletionPct: safePct(stats.householdsResponded, stats.householdsInvited),
          mealsSelectedPct: safePct(stats.mealsSelected, stats.attending),
          seatingAssignedPct: safePct(seatedAttending, stats.attending),
        },
      },
    });
  },

  async getHistory(householdId: string): Promise<AuditEvent[]> {
    await simulateRequest();
    requireSession();
    return clone(getDb().audit.filter((e) => e.householdId === householdId).sort((a, b) => a.at.localeCompare(b.at)));
  },

  async listSongRequests(options?: { includeArchived?: boolean }): Promise<SongRequest[]> {
    await simulateRequest();
    requireSession();
    const list = getDb().songRequests;
    return clone(options?.includeArchived ? list : list.filter((s) => !s.archivedAt));
  },

  async moderateSongRequest(
    songId: string,
    input: { moderationStatus?: SongModerationStatus; archived?: boolean; expectedVersion?: number },
  ): Promise<SongRequest> {
    await simulateRequest(120, 260);
    requireSession('rsvps.manage');
    return mutate((db) => {
      const song = db.songRequests.find((s) => s.id === songId);
      if (!song) throw new ServiceError('NOT_FOUND', 'Song request not found.');
      const nowIso = new Date(clock.now()).toISOString();
      if (input.moderationStatus !== undefined) {
        song.moderationStatus = input.moderationStatus;
        song.moderatedAt = input.moderationStatus === 'pending' ? null : nowIso;
      }
      if (input.archived !== undefined) {
        song.archivedAt = input.archived ? (song.archivedAt ?? nowIso) : null;
      }
      song.version = (song.version ?? 1) + 1;
      song.updatedAt = nowIso;
      return clone(song);
    });
  },

  async deleteSongRequest(songId: string): Promise<void> {
    await simulateRequest(120, 260);
    requireSession('guests.manage');
    mutate((db) => {
      const idx = db.songRequests.findIndex((s) => s.id === songId);
      if (idx === -1) throw new ServiceError('NOT_FOUND', 'Song request not found.');
      db.songRequests.splice(idx, 1);
    });
  },

  async listMessages(options?: { includeArchived?: boolean }): Promise<GuestMessage[]> {
    await simulateRequest();
    requireSession('guests.manage');
    const list = getDb().messages;
    const filtered = options?.includeArchived ? list : list.filter((m) => !m.archivedAt);
    return clone([...filtered].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  },

  async updateMessageState(
    messageId: string,
    input: { read?: boolean; archived?: boolean; expectedVersion?: number },
  ): Promise<GuestMessage> {
    await simulateRequest(120, 260);
    requireSession('guests.manage');
    return mutate((db) => {
      const msg = db.messages.find((m) => m.id === messageId);
      if (!msg) throw new ServiceError('NOT_FOUND', 'Guest message not found.');
      const nowIso = new Date(clock.now()).toISOString();
      if (input.read !== undefined) {
        msg.readAt = input.read ? (msg.readAt ?? nowIso) : null;
      }
      if (input.archived !== undefined) {
        msg.archivedAt = input.archived ? (msg.archivedAt ?? nowIso) : null;
      }
      msg.version = (msg.version ?? 1) + 1;
      msg.updatedAt = nowIso;
      return clone(msg);
    });
  },

  async deleteMessage(messageId: string): Promise<void> {
    await simulateRequest(120, 260);
    requireSession('guests.manage');
    mutate((db) => {
      const idx = db.messages.findIndex((m) => m.id === messageId);
      if (idx === -1) throw new ServiceError('NOT_FOUND', 'Guest message not found.');
      db.messages.splice(idx, 1);
    });
  },

  async getMealSummary(): Promise<MealSummary> {
    await simulateRequest();
    requireSession();
    return clone(computeMealSummary(getDb()));
  },
};
