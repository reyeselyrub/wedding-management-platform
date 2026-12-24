import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { WorkerConfig } from '../config/env';
import { isValidOpaqueSessionId, sha256Hex } from '../crypto/sessionCrypto';
import { createGuestAccessSupabaseClient, createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type {
  AdminUpdateGuestResponseInput,
  GuestSubmitRsvpInput,
  ListRsvpsQuery,
} from '../schemas/rsvp';
import { processDueEmailJobs } from './emailDispatchService';
import { listGuestRows, type GuestRowView } from './guestHouseholdService';
import { validateActiveGuestSession, type GuestAuthorizedResult } from './invitationService';
import type { LocalEmailDeliveryAdapter } from './localMailpitSmtp';
import {
  buildHouseholdRsvpMap,
  type RsvpGuestResponseView,
  type RsvpPlusOneView,
  type RsvpView,
} from './rsvpProjection';

export { buildHouseholdRsvpMap, type RsvpGuestResponseView, type RsvpPlusOneView, type RsvpView };

/**
 * Phase 5 Real RSVP Persistence, Administrative Override & Attendance Tracking Service.
 *
 * Security & Integrity Invariants:
 * - Guest RSVP reads & writes execute strictly via `createGuestAccessSupabaseClient`
 *   (`guest_access_manager` DB role) + validated `HttpOnly` guest session + constant-time
 *   `X-Guest-CSRF-Token` verification. ZERO `service_role` usage.
 * - Administrative reads, overrides, and overview metrics execute strictly via
 *   `createRequestScopedSupabaseClient` (authenticated AAL2 JWT + live PostgreSQL RLS + RBAC).
 * - Multi-record RSVP mutations run inside single ACID PostgreSQL transactions
 *   (`guest_submit_rsvp_atomic` and `admin_update_guest_response_atomic`) with row locking,
 *   optimistic revision fencing (`409 CONFLICT`), and payload-bound idempotency keys.
 * - Optional local Mailpit confirmation emails are strictly decoupled from the committed
 *   DB transaction, deduplicated on idempotent replays, and disabled in production (Phase 7).
 * - Dietary restrictions, private guest messages, invitation tokens, and guest session IDs
 *   are NEVER written to application logs or audit metadata.
 */

export interface GuestRsvpSubmitResult {
  readonly rsvp: RsvpView;
  readonly invitation: GuestAuthorizedResult['invitationContext'];
  readonly idempotentReplay: boolean;
  readonly isEdit: boolean;
  readonly confirmationEmail: {
    readonly mode: 'local_mailpit' | 'resend' | 'skipped';
    readonly delivered: boolean;
  };
}

export interface DashboardStatsView {
  readonly invited: number;
  readonly householdsInvited: number;
  readonly householdsResponded: number;
  readonly confirmedHouseholds: number;
  readonly attending: number;
  readonly declined: number;
  readonly pending: number;
  readonly plusOnes: number;
  readonly mealsSelected: number;
  readonly dietaryRestrictions: number;
  readonly responseRate: number;
}

export interface DashboardTaskView {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly due?: string;
  readonly tone: 'urgent' | 'soon' | 'info';
  readonly href: string;
}

export interface DashboardOverviewView {
  readonly stats: DashboardStatsView;
  readonly recentResponses: Array<{
    readonly householdId: string;
    readonly householdName: string;
    readonly at: string;
    readonly attending: number;
    readonly declined: number;
  }>;
  readonly activity: Array<{
    readonly id: string;
    readonly type: string;
    readonly at: string;
    readonly actor: { readonly kind: 'guest' | 'user' | 'system'; readonly id?: string; readonly name: string };
    readonly householdId?: string;
    readonly invitationId?: string;
    readonly summary: string;
  }>;
  readonly tasks: DashboardTaskView[];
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

function assertRsvpsManage(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'rsvps.manage')) {
    throw Errors.forbidden('Missing required permission: rsvps.manage.');
  }
  return weddingId;
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function canonicalSubmissionHashInput(input: GuestSubmitRsvpInput): string {
  const sortedResponses = [...input.responses]
    .map((r) => ({
      guestId: r.guestId,
      attending: r.attending,
      mealOptionId: r.attending ? (r.mealOptionId ?? null) : null,
      dietaryRestrictions: r.attending ? (r.dietaryRestrictions?.trim() || null) : null,
    }))
    .sort((a, b) => a.guestId.localeCompare(b.guestId));

  return JSON.stringify({
    eventId: input.eventId ?? null,
    responses: sortedResponses,
    plusOne: input.plusOne
      ? {
          fullName: input.plusOne.fullName.trim().replace(/\s+/g, ' '),
          mealOptionId: input.plusOne.mealOptionId ?? null,
          dietaryRestrictions: input.plusOne.dietaryRestrictions?.trim() || null,
        }
      : null,
    song: input.song?.title
      ? { title: input.song.title.trim(), artist: (input.song.artist ?? '').trim() }
      : null,
    message: (input.message ?? '').trim(),
  });
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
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

// =============================================================================
// 1. Guest RSVP Retrieval & Transactional Submission (Isolated Guest Session)
// =============================================================================

export async function getGuestRsvpState(
  config: WorkerConfig,
  rawGuestSessionId: string | null | undefined,
): Promise<GuestAuthorizedResult & { readonly guestCsrfToken?: string }> {
  const validated = await validateActiveGuestSession(config, rawGuestSessionId ?? null);
  if (!validated) {
    throw Errors.unauthenticated('Open your personal invitation link to view or update your RSVP.');
  }
  return validated;
}

export async function submitGuestRsvp(
  config: WorkerConfig,
  rawGuestSessionId: string | null | undefined,
  guestCsrfHeader: string | undefined,
  input: GuestSubmitRsvpInput,
  idempotencyKey: string | undefined,
  requestId: string,
  localEmailAdapter: LocalEmailDeliveryAdapter,
  logger: Logger,
): Promise<GuestRsvpSubmitResult> {
  if (!rawGuestSessionId || !isValidOpaqueSessionId(rawGuestSessionId)) {
    throw Errors.unauthenticated('Your invitation session is missing or expired. Please reopen your invitation link.');
  }
  if (!guestCsrfHeader || guestCsrfHeader.trim().length < 16) {
    throw Errors.forbidden('Missing guest CSRF protection token.');
  }

  // 1. Validate guest session & verify session-bound guest CSRF token in constant time.
  const sessionHashHex = await sha256Hex(rawGuestSessionId);
  const guestClient = createGuestAccessSupabaseClient(config);

  const { data: sessionData, error: sessionErr } = await guestClient.rpc('guest_session_validate', {
    p_session_id_hash_hex: sessionHashHex,
  });

  if (sessionErr || !sessionData) {
    throw Errors.dependencyUnavailable('Unable to verify your invitation session.');
  }

  const sessRow = sessionData as unknown as {
    status: 'ok' | 'invalid' | 'expired' | 'revoked' | 'replaced' | 'unavailable';
    csrfTokenHashHex?: string;
    weddingRaw?: { id?: string };
  };

  if (sessRow.status === 'expired') {
    throw Errors.expired('This invitation link has expired.');
  }
  if (sessRow.status === 'revoked' || sessRow.status === 'replaced') {
    throw Errors.revoked('This invitation link is no longer active.');
  }
  if (sessRow.status !== 'ok' || !sessRow.csrfTokenHashHex) {
    throw Errors.unauthenticated('Your invitation session is no longer active.');
  }

  const providedCsrfHash = await sha256Hex(guestCsrfHeader.trim());
  if (!constantTimeHexEqual(providedCsrfHash, sessRow.csrfTokenHashHex)) {
    throw Errors.forbidden('Invalid guest CSRF protection token.');
  }

  // 2. Compute canonical payload SHA-256 hash when an idempotency key is provided.
  const effectiveIdemKey = idempotencyKey?.trim() || input.idempotencyKey?.trim() || undefined;
  const requestHashHex = effectiveIdemKey
    ? await sha256Hex(canonicalSubmissionHashInput(input))
    : undefined;

  // 3. Execute single atomic PostgreSQL transaction via `guest_access_manager`.
  const rpcPayloadResponses = input.responses.map((r) => ({
    guestId: r.guestId,
    attending: r.attending,
    ...(r.attending && r.mealOptionId ? { mealOptionId: r.mealOptionId } : {}),
    ...(r.attending && r.dietaryRestrictions ? { dietaryRestrictions: r.dietaryRestrictions } : {}),
  }));

  const rpcPlusOne = input.plusOne
    ? {
        fullName: input.plusOne.fullName,
        ...(input.plusOne.mealOptionId ? { mealOptionId: input.plusOne.mealOptionId } : {}),
        ...(input.plusOne.dietaryRestrictions ? { dietaryRestrictions: input.plusOne.dietaryRestrictions } : {}),
      }
    : null;

  const rpcSong = input.song?.title
    ? { title: input.song.title, artist: input.song.artist ?? '' }
    : null;

  const { data: rpcData, error: rpcErr } = await guestClient.rpc('guest_submit_rsvp_atomic', {
    p_session_id_hash_hex: sessionHashHex,
    p_responses: rpcPayloadResponses,
    p_plus_one: rpcPlusOne ?? undefined,
    p_song: rpcSong ?? undefined,
    p_message: input.message ?? '',
    p_expected_revision: input.expectedRevision ?? undefined,
    p_idempotency_key: effectiveIdemKey ?? undefined,
    p_request_hash_hex: requestHashHex ?? undefined,
    p_event_id: input.eventId ?? undefined,
    p_request_id: requestId,
  });

  if (rpcErr || !rpcData) {
    const code = rpcErr?.code;
    const msg = rpcErr?.message ?? '';
    if (code === 'P0003') {
      throw Errors.unauthenticated('Your invitation session is no longer valid.');
    }
    if (code === 'P0005') {
      throw Errors.revoked('This invitation link is no longer active.');
    }
    if (code === 'P0006') {
      throw Errors.expired('This invitation link has expired.');
    }
    if (code === 'P0004') {
      throw Errors.deadlinePassed(msg || 'The RSVP deadline has passed. Please contact our coordinator.');
    }
    if (code === '40001') {
      throw Errors.conflict(
        'Your household RSVP was updated from another device or by your hosts. Please reload to review the latest response before saving.',
      );
    }
    if (code === 'P0008') {
      throw Errors.conflict('This submission key was already used for a different RSVP response.');
    }
    if (code === 'P0007') {
      throw Errors.forbidden('This household is not invited to the selected event.');
    }
    if (code === '42501') {
      throw Errors.forbidden(msg || 'You are not authorized to submit this RSVP response.');
    }
    if (code === '23514' || code === '22P02' || code === '22023') {
      throw Errors.validation(msg || 'Please review your RSVP selections and try again.');
    }
    throw Errors.dependencyUnavailable('Unable to save your RSVP right now. Please try again.');
  }

  const committed = rpcData as unknown as {
    status: 'ok';
    idempotentReplay: boolean;
    isEdit: boolean;
    rsvp: RsvpView;
    invitationContext: GuestAuthorizedResult['invitationContext'];
    confirmationContext?: {
      weddingTitle: string;
      householdName: string;
      primaryGuestName: string;
      primaryGuestEmail?: string | null;
      attendingCount: number;
      declinedCount: number;
      isEdit: boolean;
    };
  };

  logger.info(
    committed.idempotentReplay ? 'rsvp.idempotent_replay' : committed.isEdit ? 'rsvp.updated' : 'rsvp.submitted',
    {
      householdId: committed.rsvp.householdId,
      invitationId: committed.rsvp.invitationId,
      revision: committed.rsvp.revision,
      idempotentReplay: committed.idempotentReplay,
      isEdit: committed.isEdit,
      attendingCount:
        committed.rsvp.responses.filter((r) => r.attending).length + (committed.rsvp.plusOne ? 1 : 0),
    },
  );

  // 4. Transactional outbox RSVP confirmation email (ONLY on fresh non-replay commit;
  //    strictly isolated so any email/provider failure NEVER rolls back or fails the RSVP).
  let confirmationEmail: { mode: 'local_mailpit' | 'resend' | 'skipped'; delivered: boolean } = {
    mode: 'skipped',
    delivered: false,
  };

  const primaryGuestEmail = committed.confirmationContext?.primaryGuestEmail;
  const sessionWeddingId =
    typeof sessRow.weddingRaw?.id === 'string' && sessRow.weddingRaw.id.length > 0
      ? sessRow.weddingRaw.id
      : undefined;

  if (
    !committed.idempotentReplay &&
    typeof primaryGuestEmail === 'string' &&
    primaryGuestEmail.length > 0 &&
    committed.confirmationContext
  ) {
    const ctx = committed.confirmationContext;
    const actionLabel = ctx.isEdit ? 'updated' : 'received';
    const attendanceSummary =
      ctx.attendingCount > 0
        ? `${ctx.attendingCount} attending${ctx.declinedCount > 0 ? `, ${ctx.declinedCount} unable to attend` : ''}`
        : 'Unable to attend';

    if (config.emailDispatchDbKey && config.emailProvider !== 'disabled' && sessionWeddingId) {
      const idemKey = `rsvp:${committed.rsvp.id}:rev:${committed.rsvp.revision}`;
      const kind = ctx.isEdit ? 'rsvp_update' : 'rsvp_confirmation';
      try {
        await guestClient.rpc('enqueue_rsvp_confirmation_outbox', {
          p_wedding_id: sessionWeddingId,
          p_household_id: committed.rsvp.householdId,
          p_invitation_id: committed.rsvp.invitationId,
          p_kind: kind,
          p_recipient_email: primaryGuestEmail,
          p_subject: ctx.isEdit
            ? `Your RSVP has been updated — ${ctx.weddingTitle}`
            : `We received your RSVP — ${ctx.weddingTitle}`,
          p_idempotency_key: idemKey,
          p_business_event_ref: idemKey,
          p_provider_mode: config.emailProvider,
          p_render_context: {
            rsvpSummary: `${attendanceSummary} (Revision ${committed.rsvp.revision})`,
          },
        });

        const dispatchSummary = await processDueEmailJobs(config, {
          weddingId: sessionWeddingId,
          batchSize: 5,
          logger,
        });
        confirmationEmail = {
          mode: config.emailProvider === 'resend' ? 'resend' : 'local_mailpit',
          delivered: dispatchSummary.acceptedCount > 0,
        };
      } catch (err) {
        logger.warn('rsvp.confirmation_email_deferred', {
          householdId: committed.rsvp.householdId,
          revision: committed.rsvp.revision,
          error: err,
        });
        confirmationEmail = {
          mode: config.emailProvider === 'resend' ? 'resend' : 'local_mailpit',
          delivered: false,
        };
      }
    } else if (config.appEnv !== 'production') {
      try {
        confirmationEmail = await localEmailAdapter.sendLocalEmail(config, {
          to: primaryGuestEmail,
          subject: `[Local Test] RSVP ${actionLabel} — ${ctx.weddingTitle}`,
          textBody: [
            `Hello ${ctx.primaryGuestName},`,
            '',
            `Your RSVP for ${ctx.weddingTitle} (${ctx.householdName}) has been ${actionLabel}.`,
            `Summary: ${attendanceSummary} (Revision ${committed.rsvp.revision}).`,
            '',
            'This message was captured locally by Mailpit for development testing.',
          ].join('\n'),
        });
      } catch {
        confirmationEmail = { mode: 'skipped', delivered: false };
      }
    }
  }

  return {
    rsvp: committed.rsvp,
    invitation: committed.invitationContext,
    idempotentReplay: committed.idempotentReplay,
    isEdit: committed.isEdit,
    confirmationEmail,
  };
}

// =============================================================================
// 2. Administrative RSVP Listing, Override & Dashboard Overview (AAL2 + RLS)
// =============================================================================

export async function listAdminRsvps(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  query: ListRsvpsQuery,
): Promise<RsvpView[]> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const [rsvpsRes, guestsRes, householdsRes, mealsSelRes, songsRes, messagesRes] = await Promise.all([
    client
      .from('rsvps')
      .select('id, household_id, invitation_id, event_id, guest_id, status, dietary_restrictions, revision, submitted_at, updated_at, updated_by_actor')
      .eq('wedding_id', weddingId),
    client
      .from('guests')
      .select('id, household_id, first_name, last_name, is_primary, plus_one_of, archived_at, created_at')
      .eq('wedding_id', weddingId),
    client.from('households').select('id, name').eq('wedding_id', weddingId),
    client.from('meal_selections').select('rsvp_id, guest_id, meal_option_id').eq('wedding_id', weddingId),
    client
      .from('song_requests')
      .select('household_id, title, artist')
      .eq('wedding_id', weddingId)
      .is('archived_at', null),
    roleHasPermission(principal.role, 'guests.manage')
      ? client
          .from('guest_messages')
          .select('household_id, body')
          .eq('wedding_id', weddingId)
          .is('archived_at', null)
      : Promise.resolve({ data: [] as Array<{ household_id: string; body: string }>, error: null }),
  ]);

  if (rsvpsRes.error || guestsRes.error || householdsRes.error) {
    throw Errors.forbidden('Unable to load RSVP responses for this wedding.');
  }

  const rsvpMap = buildHouseholdRsvpMap({
    rsvps: rsvpsRes.data ?? [],
    guests: guestsRes.data ?? [],
    mealSelections: mealsSelRes.data ?? [],
    songRequests: songsRes.data ?? [],
    guestMessages: messagesRes.data ?? [],
    eventIdFilter: query.eventId,
  });

  const hhNameById = new Map((householdsRes.data ?? []).map((h) => [h.id, h.name]));
  const guestNamesByHh = new Map<string, string[]>();
  for (const g of guestsRes.data ?? []) {
    if (g.archived_at !== null) continue;
    const arr = guestNamesByHh.get(g.household_id) ?? [];
    arr.push(`${g.first_name} ${g.last_name}`);
    guestNamesByHh.set(g.household_id, arr);
  }

  const q = query.q?.trim().toLowerCase() ?? '';
  let list = Array.from(rsvpMap.values());

  if (query.householdId) {
    list = list.filter((r) => r.householdId === query.householdId);
  }
  if (query.status && query.status !== 'all') {
    list = list.filter((r) => {
      const attendingCount = r.responses.filter((x) => x.attending).length + (r.plusOne ? 1 : 0);
      return query.status === 'attending' ? attendingCount > 0 : attendingCount === 0;
    });
  }
  if (q) {
    list = list.filter((r) => {
      const hay = [
        hhNameById.get(r.householdId) ?? '',
        ...(guestNamesByHh.get(r.householdId) ?? []),
        r.plusOne?.fullName ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return list.slice(0, query.limit ?? 200);
}

export async function adminUpdateGuestResponse(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  guestId: string,
  input: AdminUpdateGuestResponseInput,
  requestId: string,
  logger: Logger,
): Promise<GuestRowView> {
  const weddingId = assertRsvpsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const clearMeal = input.mealOptionId === null || input.mealOptionId === '';
  const mealOptionId = typeof input.mealOptionId === 'string' && input.mealOptionId.length > 0 ? input.mealOptionId : null;

  const { data, error } = await client.rpc('admin_update_guest_response_atomic', {
    p_wedding_id: weddingId,
    p_guest_id: guestId,
    p_rsvp_status: input.rsvpStatus ?? undefined,
    p_meal_option_id: mealOptionId ?? undefined,
    p_clear_meal: clearMeal,
    p_dietary_restrictions: input.dietaryRestrictions ?? undefined,
    p_expected_revision: input.expectedRevision ?? undefined,
    p_event_id: input.eventId ?? undefined,
    p_actor_name: principal.fullName,
    p_request_id: requestId,
  });

  if (error || !data) {
    const code = error?.code;
    const msg = error?.message ?? '';
    if (code === '42501') {
      throw Errors.forbidden(msg || 'You do not have permission to modify guest responses for this wedding.');
    }
    if (code === 'P0002') {
      throw Errors.notFound('Guest was not found in this wedding.');
    }
    if (code === '40001') {
      throw Errors.conflict('This household RSVP was modified elsewhere. Refresh the page and try again.');
    }
    if (code === 'P0007') {
      throw Errors.forbidden('This household is not invited to the selected event.');
    }
    if (code === '23514' || code === '22P02') {
      throw Errors.validation(msg || 'Invalid RSVP update values.');
    }
    throw Errors.dependencyUnavailable('Unable to update guest response.');
  }

  const updated = data as unknown as {
    guestId: string;
    householdId: string;
    rsvpStatus: string;
    revision: number;
    deadlineOverride: boolean;
  };

  logger.info(updated.deadlineOverride ? 'rsvp.deadline_override' : 'rsvp.admin_updated', {
    weddingId,
    guestId: updated.guestId,
    householdId: updated.householdId,
    rsvpStatus: updated.rsvpStatus,
    revision: updated.revision,
    deadlineOverride: updated.deadlineOverride,
  });

  // Hydrate full authoritative `GuestRowView` for the updated guest.
  const { rows } = await listGuestRows(config, principal, {
    archived: 'all',
    rsvp: 'all',
    page: 1,
    pageSize: 500,
    householdId: updated.householdId,
  });
  const row = rows.find((r) => r.guest.id === guestId);
  if (!row) {
    throw Errors.notFound('Updated guest row could not be loaded.');
  }
  return row;
}

export async function getDashboardOverview(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<DashboardOverviewView> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const [
    weddingRes,
    settingsRes,
    householdsRes,
    guestsRes,
    invitationsRes,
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
      .select('id, household_id, first_name, last_name, is_primary, plus_one_of, archived_at, dietary_notes, created_at')
      .eq('wedding_id', weddingId),
    client
      .from('invitations')
      .select('id, household_id, status, sent_at, opened_at, expires_at, revoked_at')
      .eq('wedding_id', weddingId)
      .is('revoked_at', null),
    client
      .from('rsvps')
      .select('id, household_id, invitation_id, event_id, guest_id, status, dietary_restrictions, revision, submitted_at, updated_at, updated_by_actor')
      .eq('wedding_id', weddingId),
    client.from('meal_selections').select('rsvp_id, guest_id, meal_option_id').eq('wedding_id', weddingId),
    client.from('meal_options').select('id, label').eq('wedding_id', weddingId),
    client
      .from('song_requests')
      .select('household_id, title, artist')
      .eq('wedding_id', weddingId)
      .is('archived_at', null),
    roleHasPermission(principal.role, 'guests.manage')
      ? client
          .from('guest_messages')
          .select('household_id, body')
          .eq('wedding_id', weddingId)
          .is('archived_at', null)
      : Promise.resolve({ data: [] as Array<{ household_id: string; body: string }>, error: null }),
    client.from('seating_assignments').select('guest_id, table_id').eq('wedding_id', weddingId),
    client
      .from('seating_tables')
      .select('id, name, capacity')
      .eq('wedding_id', weddingId)
      .is('archived_at', null),
    client
      .from('audit_logs')
      .select('id, event_type, occurred_at, actor_kind, actor_id, actor_name, household_id, invitation_id, summary')
      .eq('wedding_id', weddingId)
      .order('occurred_at', { ascending: false })
      .limit(10),
  ]);

  if (householdsRes.error || guestsRes.error || rsvpsRes.error) {
    throw Errors.forbidden('Unable to load dashboard overview for this wedding.');
  }

  const activeGuests = (guestsRes.data ?? []).filter((g) => g.archived_at === null);
  const invitedGuests = activeGuests.filter((g) => g.plus_one_of === null);
  const activePlusOnes = activeGuests.filter((g) => g.plus_one_of !== null);

  const activeHhIds = new Set(invitedGuests.map((g) => g.household_id));
  const householdsInvited = (householdsRes.data ?? []).filter((h) => activeHhIds.has(h.id));
  const hhNameById = new Map((householdsRes.data ?? []).map((h) => [h.id, h.name]));

  const rsvpMap = buildHouseholdRsvpMap({
    rsvps: rsvpsRes.data ?? [],
    guests: guestsRes.data ?? [],
    mealSelections: mealsSelRes.data ?? [],
    songRequests: songsRes.data ?? [],
    guestMessages: messagesRes.data ?? [],
  });

  // Authoritative per-guest status & preferences (zero multi-event double counting).
  const statusByGuest = new Map<string, 'attending' | 'declined' | 'pending'>();
  const mealByGuest = new Map<string, string>();
  const dietaryByGuest = new Map<string, string>();

  for (const rsvp of rsvpMap.values()) {
    for (const r of rsvp.responses) {
      statusByGuest.set(r.guestId, r.attending ? 'attending' : 'declined');
      if (r.attending && r.mealOptionId) mealByGuest.set(r.guestId, r.mealOptionId);
      if (r.attending && r.dietaryRestrictions) dietaryByGuest.set(r.guestId, r.dietaryRestrictions);
    }
    if (rsvp.plusOne?.guestId) {
      statusByGuest.set(rsvp.plusOne.guestId, 'attending');
      if (rsvp.plusOne.mealOptionId) mealByGuest.set(rsvp.plusOne.guestId, rsvp.plusOne.mealOptionId);
      if (rsvp.plusOne.dietaryRestrictions) dietaryByGuest.set(rsvp.plusOne.guestId, rsvp.plusOne.dietaryRestrictions);
    }
  }

  const mealLabelById = new Map((mealsOptRes.data ?? []).map((m) => [m.id, m.label]));

  const attendingGuests = activeGuests.filter((g) => statusByGuest.get(g.id) === 'attending');
  const declinedInvited = invitedGuests.filter((g) => statusByGuest.get(g.id) === 'declined');
  const pendingInvited = invitedGuests.filter((g) => (statusByGuest.get(g.id) ?? 'pending') === 'pending');
  const confirmedPlusOnes = activePlusOnes.filter((g) => statusByGuest.get(g.id) === 'attending');

  const respondedHouseholds = householdsInvited.filter((h) => rsvpMap.has(h.id));
  const confirmedHouseholds = respondedHouseholds.filter((h) => {
    const r = rsvpMap.get(h.id)!;
    return r.responses.some((x) => x.attending) || !!r.plusOne;
  });

  const mealsSelected = attendingGuests.filter((g) => {
    const mid = mealByGuest.get(g.id);
    return mid ? mealLabelById.has(mid) : false;
  }).length;

  const dietaryRestrictions = attendingGuests.filter((g) => {
    const note = dietaryByGuest.get(g.id) ?? g.dietary_notes ?? '';
    return note.trim().length > 0;
  }).length;

  const stats: DashboardStatsView = {
    invited: invitedGuests.length,
    householdsInvited: householdsInvited.length,
    householdsResponded: respondedHouseholds.length,
    confirmedHouseholds: confirmedHouseholds.length,
    attending: attendingGuests.length,
    declined: declinedInvited.length,
    pending: pendingInvited.length,
    plusOnes: confirmedPlusOnes.length,
    mealsSelected,
    dietaryRestrictions,
    responseRate: householdsInvited.length > 0 ? respondedHouseholds.length / householdsInvited.length : 0,
  };

  // Recent responses (top 6 households sorted by latest update)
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

  // Tasks derived strictly from persisted PostgreSQL records
  const nowMs = Date.now();
  const activeInvs = invitationsRes.data ?? [];
  const failedInvs = activeInvs.filter((i) => i.status === 'delivery_failed');
  const notSentInvs = activeInvs.filter((i) => i.status === 'not_sent');
  const followUps = activeInvs.filter((i) => {
    if (rsvpMap.has(i.household_id)) return false;
    if (i.status === 'delivery_failed') return true;
    const sentAge = i.sent_at ? nowMs - Date.parse(i.sent_at) : 0;
    return (i.status === 'sent' || i.status === 'opened') && sentAge > 14 * 86_400_000;
  });

  const seatedGuestIds = new Set((seatsRes.data ?? []).map((s) => s.guest_id));
  const unseatedAttending = attendingGuests.filter((g) => !seatedGuestIds.has(g.id));
  const seatCountByTable = new Map<string, number>();
  for (const s of seatsRes.data ?? []) {
    seatCountByTable.set(s.table_id, (seatCountByTable.get(s.table_id) ?? 0) + 1);
  }
  const overCapacityTables = (tablesRes.data ?? []).filter(
    (t) => (seatCountByTable.get(t.id) ?? 0) > t.capacity,
  );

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
  if (overCapacityTables.length > 0) {
    tasks.push({
      id: 'task-capacity',
      title: `${pluralize(overCapacityTables.length, 'table')} over capacity`,
      detail: overCapacityTables.map((t) => t.name).join(', '),
      tone: 'urgent',
      href: '/dashboard/seating',
    });
  }
  if (unseatedAttending.length > 0) {
    tasks.push({
      id: 'task-seating',
      title: `Seat ${pluralize(unseatedAttending.length, 'confirmed guest')}`,
      detail: 'Attending guests without a table.',
      tone: 'info',
      href: '/dashboard/seating',
    });
  }

  const deadlineIso = settingsRes.data?.rsvp_deadline;
  const timeZone = weddingRes.data?.time_zone ?? 'UTC';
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

  const activity = (auditRes.data ?? []).map((e) => ({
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

  return {
    stats,
    recentResponses,
    activity,
    tasks,
  };
}
