import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { WorkerConfig } from '../config/env';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { ActivityQueryInput } from '../schemas/reporting';
import { computeMessagesSummary, computeSongsSummary } from './guestContentService';
import { computeCateringSummary } from './mealService';
import { buildHouseholdRsvpMap, type DashboardOverviewView, type DashboardStatsView, type DashboardTaskView } from './rsvpService';
import { computeSeatingPlan } from './seatingService';

/**
 * Phase 6D Authoritative Dashboard Analytics & Permission-Filtered Activity Service.
 *
 * Security & Consistency Invariants:
 * - Executes strictly through the caller's request-scoped AAL2 RLS Supabase
 *   client (`authenticated`). ZERO `service_role` bypass.
 * - Reuses Phase 5 (`buildHouseholdRsvpMap`), Phase 6A (`computeCateringSummary`),
 *   Phase 6B (`computeSeatingPlan`), and Phase 6C (`computeSongsSummary` /
 *   `computeMessagesSummary`) so Overview metrics mathematically agree with
 *   every module page without duplicate or drifting calculations.
 * - Never exposes private guest message bodies or detailed free-text dietary
 *   restrictions in general overview responses.
 * - Withholds private message counts and `message.*` activity events from
 *   roles lacking `guests.manage` (`coordinator`, `viewer`).
 * - Guards all percentage denominators against division by zero (`0`, never
 *   `NaN` or `Infinity`).
 */

export interface EventAttendanceMetricView {
  readonly eventId: string;
  readonly title: string;
  readonly kind: string;
  readonly attending: number;
  readonly declined: number;
  readonly pending: number;
}

export interface DashboardAnalyticsView {
  readonly timeZone: string;
  readonly generatedAt: string;
  readonly attendance: {
    readonly invited: number;
    readonly attending: number;
    readonly declined: number;
    readonly pending: number;
    readonly confirmedPlusOnes: number;
    readonly responseRate: number;
    readonly acceptanceRate: number;
    readonly householdCompletionRate: number;
    readonly byEvent: EventAttendanceMetricView[];
  };
  readonly invitations: {
    readonly eligibleHouseholds: number;
    readonly generated: number;
    readonly notGenerated: number;
    readonly notSent: number;
    readonly sent: number;
    readonly opened: number;
    readonly responded: number;
    readonly deliveryFailed: number;
    readonly expired: number;
    readonly revoked: number;
    readonly replaced: number;
  };
  readonly meals: {
    readonly confirmedAttendees: number;
    readonly selected: number;
    readonly missingSelections: number;
    readonly archivedSelections: number;
    readonly dietaryCount: number;
    readonly completionRate: number;
    readonly byOption: Array<{
      readonly optionId: string;
      readonly label: string;
      readonly category: string;
      readonly count: number;
      readonly active: boolean;
    }>;
  };
  readonly seating: {
    readonly confirmedAttendees: number;
    readonly seatedAttendees: number;
    readonly unassignedAttendees: number;
    readonly tableCount: number;
    readonly totalCapacity: number;
    readonly occupiedSeats: number;
    readonly remainingSeats: number;
    readonly fullTablesCount: number;
    readonly overCapacityTablesCount: number;
    readonly completionRate: number;
  };
  readonly songsAndMessages: {
    readonly totalSongRequests: number;
    readonly uniqueSongs: number;
    readonly approvedSongs: number;
    readonly pendingSongs: number;
    readonly rejectedSongs: number;
    readonly approvedPlaylistCount: number;
    readonly messageCount: number | null;
    readonly unreadMessageCount: number | null;
    readonly privateMessagesAuthorized: boolean;
  };
  readonly progress: {
    readonly invitationsPreparedPct: number;
    readonly rsvpCompletionPct: number;
    readonly mealsSelectedPct: number;
    readonly seatingAssignedPct: number;
  };
}

export interface EnrichedDashboardOverviewView extends DashboardOverviewView {
  readonly analytics: DashboardAnalyticsView;
}

export interface ActivityEventView {
  readonly id: string;
  readonly type: string;
  readonly at: string;
  readonly actor: {
    readonly kind: 'guest' | 'user' | 'system';
    readonly id?: string;
    readonly name: string;
  };
  readonly householdId?: string;
  readonly invitationId?: string;
  readonly summary: string;
}

function safeRate(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return 0;
  return Math.max(0, Math.min(1, numerator / denominator));
}

function safePct(numerator: number, denominator: number): number {
  return Math.round(safeRate(numerator, denominator) * 100);
}

function pluralize(count: number, singular: string, plural?: string): string {
  return `${count} ${count === 1 ? singular : (plural ?? `${singular}s`)}`;
}

function formatDateInTimeZone(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone,
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

function requireActiveWeddingAal2(principal: AuthenticatedPrincipal): string {
  if (principal.aal !== 'aal2') {
    throw Errors.forbidden('Authenticator-based multi-factor authentication (AAL2) is required.');
  }
  if (!principal.weddingId) {
    throw Errors.forbidden('You do not have an active wedding membership.');
  }
  return principal.weddingId;
}

const SECURITY_INTERNAL_PREFIXES = ['auth.', 'mfa.', 'session.', 'password.', 'security.'];

function isActivityVisibleToPrincipal(
  eventType: string,
  principal: AuthenticatedPrincipal,
  category: ActivityQueryInput['category'] = 'all',
): boolean {
  if (SECURITY_INTERNAL_PREFIXES.some((prefix) => eventType.startsWith(prefix))) {
    return false;
  }
  if (eventType.startsWith('message.') && !roleHasPermission(principal.role, 'guests.manage')) {
    return false;
  }
  if (eventType === 'data.exported' && !roleHasPermission(principal.role, 'data.export')) {
    return false;
  }
  if (category === 'all') return true;
  if (category === 'guests') return eventType.startsWith('guest.') || eventType.startsWith('household.') || eventType.startsWith('plusone.');
  if (category === 'invitations') return eventType.startsWith('invitation.');
  if (category === 'rsvps') return eventType.startsWith('rsvp.');
  if (category === 'meals') return eventType.startsWith('meal.');
  if (category === 'seating') return eventType.startsWith('seating.');
  if (category === 'songs') return eventType.startsWith('song.');
  if (category === 'messages') return eventType.startsWith('message.');
  if (category === 'imports') return eventType === 'guest.imported';
  if (category === 'exports') return eventType === 'data.exported';
  return true;
}

export async function getEnrichedDashboardOverview(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<EnrichedDashboardOverviewView> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const canViewPrivateMessages = roleHasPermission(principal.role, 'guests.manage');

  const [
    weddingRes,
    settingsRes,
    householdsRes,
    guestsRes,
    invitationsRes,
    eventsRes,
    rsvpsRes,
    mealsSelRes,
    mealsOptRes,
    songsRes,
    messagesRes,
    seatsRes,
    tablesRes,
    auditRes,
  ] = await Promise.all([
    client.from('weddings').select('time_zone').eq('id', weddingId).single(),
    client.from('wedding_settings').select('rsvp_deadline').eq('wedding_id', weddingId).single(),
    client.from('households').select('id, name').eq('wedding_id', weddingId),
    client
      .from('guests')
      .select('id, household_id, first_name, last_name, age_group, is_primary, plus_one_of, archived_at, dietary_notes, created_at')
      .eq('wedding_id', weddingId),
    client
      .from('invitations')
      .select('id, household_id, status, sent_at, opened_at, expires_at, revoked_at, replaced_by_invitation_id')
      .eq('wedding_id', weddingId),
    client
      .from('events')
      .select('id, kind, title, sort_order')
      .eq('wedding_id', weddingId)
      .order('sort_order', { ascending: true }),
    client
      .from('rsvps')
      .select('id, household_id, invitation_id, event_id, guest_id, status, dietary_restrictions, revision, submitted_at, updated_at, updated_by_actor')
      .eq('wedding_id', weddingId),
    client.from('meal_selections').select('rsvp_id, guest_id, meal_option_id').eq('wedding_id', weddingId),
    client
      .from('meal_options')
      .select('id, label, description, category, children_only, active, sort_order')
      .eq('wedding_id', weddingId),
    client
      .from('song_requests')
      .select('id, household_id, requested_by, title, artist, moderation_status, moderated_at, archived_at, version, created_at, updated_at')
      .eq('wedding_id', weddingId),
    canViewPrivateMessages
      ? client
          .from('guest_messages')
          .select('id, household_id, read_at, archived_at')
          .eq('wedding_id', weddingId)
      : Promise.resolve({
          data: [] as Array<{
            id: string;
            household_id: string;
            read_at: string | null;
            archived_at: string | null;
          }>,
          error: null,
        }),
    client.from('seating_assignments').select('guest_id, table_id, seat_number, assigned_at').eq('wedding_id', weddingId),
    client
      .from('seating_tables')
      .select('id, name, capacity, shape, notes, event_id, sort_order, version, archived_at, created_at')
      .eq('wedding_id', weddingId),
    client
      .from('audit_logs')
      .select('id, event_type, occurred_at, actor_kind, actor_id, actor_name, household_id, invitation_id, summary')
      .eq('wedding_id', weddingId)
      .order('occurred_at', { ascending: false })
      .limit(25),
  ]);

  if (householdsRes.error || guestsRes.error || rsvpsRes.error) {
    throw Errors.forbidden('Unable to load dashboard overview for this wedding.');
  }

  const nowMs = Date.now();
  const generatedAt = new Date(nowMs).toISOString();
  const timeZone = weddingRes.data?.time_zone ?? 'UTC';
  const guests = guestsRes.data ?? [];
  const households = householdsRes.data ?? [];
  const rsvps = rsvpsRes.data ?? [];
  const mealSelections = mealsSelRes.data ?? [];
  const mealOptions = mealsOptRes.data ?? [];
  const allInvitations = invitationsRes.data ?? [];
  const events = eventsRes.data ?? [];
  const seats = seatsRes.data ?? [];
  const tables = tablesRes.data ?? [];

  const activeGuests = guests.filter((g) => g.archived_at === null);
  const invitedGuests = activeGuests.filter((g) => g.plus_one_of === null);
  const activeHhIds = new Set(invitedGuests.map((g) => g.household_id));
  const householdsInvited = households.filter((h) => activeHhIds.has(h.id));
  const hhNameById = new Map(households.map((h) => [h.id, h.name]));

  const activeSongsRaw = (songsRes.data ?? []).filter((s) => s.archived_at === null);
  const activeMsgsRaw = (messagesRes.data ?? []).filter((m) => m.archived_at === null);

  // 1. Authoritative Phase 5 RSVP projection
  const rsvpMap = buildHouseholdRsvpMap({
    rsvps,
    guests,
    mealSelections,
    songRequests: activeSongsRaw.map((s) => ({ household_id: s.household_id, title: s.title, artist: s.artist })),
    guestMessages: activeMsgsRaw.map((m) => ({ household_id: m.household_id, body: '' })),
  });

  // 2. Authoritative Phase 6A catering calculation (zero drift with MealsPage)
  const { summary: mealSummary } = computeCateringSummary({
    mealOptions,
    guests,
    households,
    rsvps,
    mealSelections,
    seatingAssignments: seats,
    seatingTables: tables.filter((t) => t.archived_at === null).map((t) => ({ id: t.id, name: t.name })),
  });

  // 3. Authoritative Phase 6B seating calculation (zero drift with SeatingPage)
  const seatingPlan = computeSeatingPlan({
    tables,
    assignments: seats,
    guests,
    households,
    events,
    rsvps,
    mealOptions,
    mealSelections,
    includeDietaryDetails: false,
  });

  // 4. Authoritative Phase 6C song & message calculations (zero drift with SongsPage / MessagesPage)
  const songsSummary = computeSongsSummary(
    (songsRes.data ?? []).map((s) => ({
      id: s.id,
      householdId: s.household_id,
      requestedBy: s.requested_by,
      title: s.title,
      artist: s.artist,
      moderationStatus: (s.moderation_status === 'approved' || s.moderation_status === 'rejected'
        ? s.moderation_status
        : 'pending') as 'pending' | 'approved' | 'rejected',
      moderatedAt: s.moderated_at,
      archivedAt: s.archived_at,
      version: s.version,
      createdAt: s.created_at,
      updatedAt: s.updated_at,
    })),
  );

  const messagesSummary = canViewPrivateMessages
    ? computeMessagesSummary(
        (messagesRes.data ?? []).map((m) => ({
          id: m.id,
          householdId: '',
          authorName: '',
          body: '',
          readAt: m.read_at,
          archivedAt: m.archived_at,
          version: 1,
          createdAt: '',
          updatedAt: '',
        })),
      )
    : null;

  // 5. Attendance totals & denominators (derived from Phase 5 + 6A authoritative counts)
  const respondedHouseholds = householdsInvited.filter((h) => rsvpMap.has(h.id));
  const confirmedHouseholds = respondedHouseholds.filter((h) => {
    const r = rsvpMap.get(h.id)!;
    return r.responses.some((x) => x.attending) || !!r.plusOne;
  });

  const invitedAttending = Math.max(0, mealSummary.confirmedAttendees - mealSummary.confirmedPlusOnes);
  const invitedResponded = invitedAttending + mealSummary.declinedGuests;

  const stats: DashboardStatsView = {
    invited: invitedGuests.length,
    householdsInvited: householdsInvited.length,
    householdsResponded: respondedHouseholds.length,
    confirmedHouseholds: confirmedHouseholds.length,
    attending: mealSummary.confirmedAttendees,
    declined: mealSummary.declinedGuests,
    pending: mealSummary.pendingGuests,
    plusOnes: mealSummary.confirmedPlusOnes,
    mealsSelected: mealSummary.attendingWithMeal,
    dietaryRestrictions: mealSummary.dietary.length,
    responseRate: safeRate(respondedHouseholds.length, householdsInvited.length),
  };

  // Event-specific attendance breakdown
  const activeGuestIdSet = new Set(activeGuests.map((g) => g.id));
  const invitedGuestIdSet = new Set(invitedGuests.map((g) => g.id));
  const byEvent: EventAttendanceMetricView[] = events.map((ev) => {
    const evRsvps = rsvps.filter((r) => r.event_id === ev.id && activeGuestIdSet.has(r.guest_id));
    const statusByGuest = new Map<string, string>();
    for (const r of evRsvps) {
      statusByGuest.set(r.guest_id, r.status);
    }
    let attending = 0;
    let declined = 0;
    for (const [gid, st] of statusByGuest) {
      if (st === 'attending') attending += 1;
      else if (st === 'declined' && invitedGuestIdSet.has(gid)) declined += 1;
    }
    const invitedRespondedForEvent = [...statusByGuest.keys()].filter((gid) => invitedGuestIdSet.has(gid)).length;
    const pending = Math.max(0, invitedGuests.length - invitedRespondedForEvent);
    return {
      eventId: ev.id,
      title: ev.title,
      kind: ev.kind,
      attending,
      declined,
      pending,
    };
  });

  // 6. Invitation lifecycle analytics (Phase 4B semantics)
  const activeInvs = allInvitations.filter((i) => i.revoked_at === null);
  const activeInvByHh = new Map(activeInvs.map((i) => [i.household_id, i]));
  const eligibleHhIds = new Set(householdsInvited.map((h) => h.id));
  const eligibleActiveInvs = activeInvs.filter((i) => eligibleHhIds.has(i.household_id));
  const generatedCount = householdsInvited.filter((h) => activeInvByHh.has(h.id)).length;
  const notGeneratedCount = Math.max(0, householdsInvited.length - generatedCount);
  const expiredCount = eligibleActiveInvs.filter((i) => Date.parse(i.expires_at) <= nowMs).length;
  const revokedCount = allInvitations.filter((i) => i.revoked_at !== null && i.replaced_by_invitation_id === null).length;
  const replacedCount = allInvitations.filter((i) => i.replaced_by_invitation_id !== null).length;

  const invitationMetrics = {
    eligibleHouseholds: householdsInvited.length,
    generated: generatedCount,
    notGenerated: notGeneratedCount,
    notSent: eligibleActiveInvs.filter((i) => i.status === 'not_sent').length,
    sent: eligibleActiveInvs.filter((i) => i.sent_at !== null).length,
    opened: eligibleActiveInvs.filter((i) => i.opened_at !== null).length,
    responded: respondedHouseholds.length,
    deliveryFailed: eligibleActiveInvs.filter((i) => i.status === 'delivery_failed').length,
    expired: expiredCount,
    revoked: revokedCount,
    replaced: replacedCount,
  };

  // 7. Recent responses (top 6 households sorted by latest update)
  const recentResponses = Array.from(rsvpMap.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6)
    .map((r) => ({
      householdId: r.householdId,
      householdName: hhNameById.get(r.householdId) ?? 'Household',
      at: r.updatedAt,
      attending: r.responses.filter((x) => x.attending).length + (r.plusOne ? 1 : 0),
      declined: r.responses.filter((x) => !x.attending).length,
    }));

  // 8. Planning tasks derived strictly from live PostgreSQL state
  const failedInvs = eligibleActiveInvs.filter((i) => i.status === 'delivery_failed');
  const notSentInvs = eligibleActiveInvs.filter((i) => i.status === 'not_sent');
  const followUps = eligibleActiveInvs.filter((i) => {
    if (rsvpMap.has(i.household_id)) return false;
    if (i.status === 'delivery_failed') return true;
    const sentAge = i.sent_at ? nowMs - Date.parse(i.sent_at) : 0;
    return (i.status === 'sent' || i.status === 'opened') && sentAge > 14 * 86_400_000;
  });

  const tasks: DashboardTaskView[] = [];
  if (failedInvs.length > 0) {
    tasks.push({
      id: 'task-failed',
      title: `Fix ${pluralize(failedInvs.length, 'bounced invitation')}`,
      detail: 'Delivery failed — check the email address and resend.',
      tone: 'urgent',
      href: '/dashboard/invitations?status=delivery_failed',
    });
  }
  if (notGeneratedCount > 0) {
    tasks.push({
      id: 'task-generate',
      title: `Generate ${pluralize(notGeneratedCount, 'household invitation')}`,
      detail: 'Households on your guest list without an active invitation link yet.',
      tone: 'soon',
      href: '/dashboard/invitations',
    });
  }
  if (notSentInvs.length > 0) {
    tasks.push({
      id: 'task-not-sent',
      title: `Send ${pluralize(notSentInvs.length, 'remaining invitation')}`,
      detail: 'Some households have not received their invitation yet.',
      tone: 'soon',
      href: '/dashboard/invitations?status=not_sent',
    });
  }
  if (followUps.length > 0) {
    tasks.push({
      id: 'task-follow-up',
      title: `Follow up with ${pluralize(followUps.length, 'household')}`,
      detail: 'Invited more than two weeks ago with no response.',
      tone: 'soon',
      href: '/dashboard/rsvps?filter=follow_up',
    });
  }
  if (seatingPlan.statistics.overCapacityTablesCount > 0) {
    tasks.push({
      id: 'task-capacity',
      title: `${pluralize(seatingPlan.statistics.overCapacityTablesCount, 'table')} over capacity`,
      detail: 'Review table seat capacities on the Seating page.',
      tone: 'urgent',
      href: '/dashboard/seating',
    });
  }
  if (seatingPlan.statistics.unassignedAttendees > 0) {
    tasks.push({
      id: 'task-seating',
      title: `Seat ${pluralize(seatingPlan.statistics.unassignedAttendees, 'confirmed guest')}`,
      detail: 'Attending guests without a table.',
      tone: 'info',
      href: '/dashboard/seating',
    });
  }
  if (mealSummary.missingSelections > 0) {
    tasks.push({
      id: 'task-meals',
      title: `Collect ${pluralize(mealSummary.missingSelections, 'missing meal selection')}`,
      detail: 'Confirmed guests who have not chosen a dinner course.',
      tone: 'info',
      href: '/dashboard/meals',
    });
  }

  const deadlineIso = settingsRes.data?.rsvp_deadline;
  if (deadlineIso) {
    const daysToDeadline = Math.ceil((Date.parse(deadlineIso) - nowMs) / 86_400_000);
    tasks.push({
      id: 'task-deadline',
      title:
        daysToDeadline >= 0
          ? `RSVP deadline in ${pluralize(daysToDeadline, 'day')}`
          : 'RSVP deadline has passed',
      detail: `Responses close on ${formatDateInTimeZone(deadlineIso, timeZone)}.`,
      due: deadlineIso,
      tone: daysToDeadline < 21 ? 'urgent' : 'info',
      href: '/dashboard/rsvps',
    });
  }

  // 9. Permission-filtered planning activity (top 10)
  const activity: ActivityEventView[] = (auditRes.data ?? [])
    .filter((e) => isActivityVisibleToPrincipal(e.event_type, principal, 'all'))
    .slice(0, 10)
    .map((e) => ({
      id: e.id,
      type: e.event_type,
      at: e.occurred_at,
      actor: {
        kind: e.actor_kind as 'guest' | 'user' | 'system',
        ...(e.actor_id ? { id: e.actor_id } : {}),
        name: e.actor_name,
      },
      ...(e.household_id ? { householdId: e.household_id } : {}),
      ...(e.invitation_id ? { invitationId: e.invitation_id } : {}),
      summary: e.summary,
    }));

  const analytics: DashboardAnalyticsView = {
    timeZone,
    generatedAt,
    attendance: {
      invited: invitedGuests.length,
      attending: mealSummary.confirmedAttendees,
      declined: mealSummary.declinedGuests,
      pending: mealSummary.pendingGuests,
      confirmedPlusOnes: mealSummary.confirmedPlusOnes,
      responseRate: safeRate(respondedHouseholds.length, householdsInvited.length),
      acceptanceRate: safeRate(invitedAttending, invitedResponded),
      householdCompletionRate: safeRate(respondedHouseholds.length, householdsInvited.length),
      byEvent,
    },
    invitations: invitationMetrics,
    meals: {
      confirmedAttendees: mealSummary.confirmedAttendees,
      selected: mealSummary.attendingWithMeal,
      missingSelections: mealSummary.missingSelections,
      archivedSelections: mealSummary.archivedSelectionsCount,
      dietaryCount: mealSummary.dietary.length,
      completionRate: safeRate(mealSummary.attendingWithMeal, mealSummary.confirmedAttendees),
      byOption: mealSummary.byOption.map((o) => ({
        optionId: o.optionId,
        label: o.label,
        category: o.category,
        count: o.count,
        active: o.active,
      })),
    },
    seating: {
      confirmedAttendees: seatingPlan.statistics.confirmedAttendees,
      seatedAttendees: seatingPlan.statistics.seatedAttendees,
      unassignedAttendees: seatingPlan.statistics.unassignedAttendees,
      tableCount: seatingPlan.statistics.tableCount,
      totalCapacity: seatingPlan.statistics.totalCapacity,
      occupiedSeats: seatingPlan.statistics.occupiedSeats,
      remainingSeats: seatingPlan.statistics.remainingSeats,
      fullTablesCount: seatingPlan.statistics.fullTablesCount,
      overCapacityTablesCount: seatingPlan.statistics.overCapacityTablesCount,
      completionRate: safeRate(seatingPlan.statistics.seatedAttendees, seatingPlan.statistics.confirmedAttendees),
    },
    songsAndMessages: {
      totalSongRequests: songsSummary.statistics.totalRequests,
      uniqueSongs: songsSummary.statistics.uniqueSongs,
      approvedSongs: songsSummary.statistics.approvedRequests,
      pendingSongs: songsSummary.statistics.pendingRequests,
      rejectedSongs: songsSummary.statistics.rejectedRequests,
      approvedPlaylistCount: songsSummary.statistics.approvedPlaylistCount,
      messageCount: messagesSummary ? messagesSummary.statistics.totalMessages : null,
      unreadMessageCount: messagesSummary ? messagesSummary.statistics.unreadMessages : null,
      privateMessagesAuthorized: canViewPrivateMessages,
    },
    progress: {
      invitationsPreparedPct: safePct(generatedCount, householdsInvited.length),
      rsvpCompletionPct: safePct(respondedHouseholds.length, householdsInvited.length),
      mealsSelectedPct: safePct(mealSummary.attendingWithMeal, mealSummary.confirmedAttendees),
      seatingAssignedPct: safePct(seatingPlan.statistics.seatedAttendees, seatingPlan.statistics.confirmedAttendees),
    },
  };

  return {
    stats,
    recentResponses,
    activity,
    tasks,
    analytics,
  };
}

export async function listDashboardActivity(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  query: ActivityQueryInput,
): Promise<ActivityEventView[]> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const fetchLimit = Math.min(100, query.limit * 3);
  const { data, error } = await client
    .from('audit_logs')
    .select('id, event_type, occurred_at, actor_kind, actor_id, actor_name, household_id, invitation_id, summary')
    .eq('wedding_id', weddingId)
    .order('occurred_at', { ascending: false })
    .limit(fetchLimit);

  if (error) {
    throw Errors.forbidden('Unable to load recent activity for this wedding.');
  }

  return (data ?? [])
    .filter((e) => isActivityVisibleToPrincipal(e.event_type, principal, query.category))
    .slice(0, query.limit)
    .map((e) => ({
      id: e.id,
      type: e.event_type,
      at: e.occurred_at,
      actor: {
        kind: e.actor_kind as 'guest' | 'user' | 'system',
        ...(e.actor_id ? { id: e.actor_id } : {}),
        name: e.actor_name,
      },
      ...(e.household_id ? { householdId: e.household_id } : {}),
      ...(e.invitation_id ? { invitationId: e.invitation_id } : {}),
      summary: e.summary,
    }));
}
