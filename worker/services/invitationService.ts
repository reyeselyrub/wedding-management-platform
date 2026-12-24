import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal } from '../auth/types';
import { requireInvitationConfig, type WorkerConfig } from '../config/env';
import {
  buildCanonicalInvitationUrl,
  decryptInvitationToken,
  encryptInvitationToken,
  generateInvitationToken,
  hashInvitationTokenHex,
  InvitationCryptoError,
  isValidInvitationTokenFormat,
} from '../crypto/invitationCrypto';
import { bytesToBase64Url, generateOpaqueSessionId, isValidOpaqueSessionId, sha256Hex } from '../crypto/sessionCrypto';
import { createGuestAccessSupabaseClient, createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type {
  BulkCreateInvitationsInput,
  CreateInvitationInput,
  ListInvitationsQuery,
  RevokeInvitationInput,
  RotateInvitationInput,
} from '../schemas/invitations';
import type { LocalEmailDeliveryAdapter } from './localMailpitSmtp';
import { buildHouseholdRsvpMap, type RsvpView } from './rsvpProjection';

/**
 * Phase 4B Real Invitation Management & Isolated Guest-Access Service.
 *
 * Security invariants:
 * - Administrative operations run strictly via `createRequestScopedSupabaseClient`
 *   (AAL2 verified JWT + PostgreSQL RLS + explicit RBAC). Zero `service_role`.
 * - General invitation listings NEVER return raw tokens, ciphertexts, hashes,
 *   nonces, or key material (`link: ''`, `token: ''`).
 * - Authorized stable-link retrieval requires `guests.manage` OR `communications.send`
 *   (explicitly denied to `viewer` and `coordinator`), decrypts with AES-256-GCM
 *   + structured AAD binding (`weddingId`, `householdId`, `invitationId`, `keyVersion`),
 *   builds canonical URLs solely from validated `PUBLIC_APP_ORIGIN`, and never logs
 *   raw tokens or usable links.
 * - Guest verification & session validation run strictly via `createGuestAccessSupabaseClient`
 *   (`guest_access_manager` DB role — zero direct table access, zero `service_role`,
 *   completely isolated from administrative `bff_sessions`).
 */

export interface SafeInvitationRecord {
  readonly id: string;
  readonly householdId: string;
  /** Always empty string in list responses; usable links are fetched only via POST /:id/link. */
  readonly token: string;
  readonly status:
    | 'not_sent'
    | 'sent'
    | 'opened'
    | 'rsvp_complete'
    | 'declined'
    | 'delivery_failed'
    | 'revoked'
    | 'replaced';
  readonly sentAt?: string;
  readonly openedAt?: string;
  readonly lastReminderAt?: string;
  readonly lastAccessedAt?: string;
  readonly accessCount?: number;
  readonly deliveryMode?: 'manual_link' | 'local_mailpit' | 'resend';
  readonly expiresAt: string;
  readonly revokedAt?: string;
  readonly revokedReason?: string;
  readonly replacedByInvitationId?: string;
  readonly createdAt?: string;
  readonly version?: number;
}

export interface AdminInvitationRowView {
  readonly invitation: SafeInvitationRecord;
  readonly household: {
    readonly id: string;
    readonly name: string;
    readonly salutation: string;
    readonly seatsAllocated: number;
    readonly plusOneAllowed: boolean;
    readonly tags: string[];
  };
  readonly primaryGuest: {
    readonly id: string;
    readonly householdId: string;
    readonly firstName: string;
    readonly lastName: string;
    readonly email?: string;
    readonly phone?: string;
    readonly ageGroup: 'adult' | 'child';
    readonly isPrimary: boolean;
    readonly archived: boolean;
    readonly createdAt: string;
  };
  readonly guestCount: number;
  readonly rsvp: RsvpView | null;
  /** Empty in general list responses to prevent bearer token exposure. */
  readonly link: string;
  readonly needsFollowUp: boolean;
}

export interface BulkCreateInvitationItemResult {
  readonly householdId: string;
  readonly status: 'created' | 'skipped' | 'failed';
  readonly invitationId?: string;
  readonly reason?: string;
}

export interface BulkCreateInvitationsResult {
  readonly createdCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
  readonly results: BulkCreateInvitationItemResult[];
}

export interface GuestAuthorizedResult {
  readonly invitationContext: {
    readonly invitationId: string;
    readonly household: {
      readonly id: string;
      readonly salutation: string;
      readonly seatsAllocated: number;
      readonly plusOneAllowed: boolean;
    };
    readonly members: Array<{
      readonly guestId: string;
      readonly firstName: string;
      readonly lastName: string;
      readonly ageGroup: 'adult' | 'child';
    }>;
    readonly rsvp: RsvpView | null;
    readonly rsvpOpen: boolean;
    readonly canEdit: boolean;
  };
  readonly wedding: Record<string, unknown>;
  readonly sessionExpiresAt: string;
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

function assertGuestsManage(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'guests.manage')) {
    throw Errors.forbidden('Missing required permission: guests.manage.');
  }
  return weddingId;
}

function assertLinkRetrievalPermission(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (
    !roleHasPermission(principal.role, 'guests.manage') &&
    !roleHasPermission(principal.role, 'communications.send')
  ) {
    throw Errors.forbidden('Your role is not authorized to retrieve usable invitation links.');
  }
  return weddingId;
}

function assertCommunicationsSend(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'communications.send')) {
    throw Errors.forbidden('Missing required permission: communications.send.');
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

/**
 * Derives a domain-separated guest-session-bound CSRF token via HMAC-SHA256
 * when `CSRF_SIGNING_SECRET` is configured so both `/verify` and reload
 * `GET /guest/session` can supply a valid in-memory guest CSRF token without
 * ever persisting CSRF material in browser storage.
 */
async function deriveGuestCsrfToken(config: WorkerConfig, opaqueGuestSessionId: string): Promise<string> {
  if (!config.csrfSigningSecret) {
    return generateOpaqueSessionId();
  }
  const keyBytes = new TextEncoder().encode(config.csrfSigningSecret);
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`guest-csrf-v1|${opaqueGuestSessionId}`),
  );
  return bytesToBase64Url(new Uint8Array(sig));
}

/**
 * Computes default invitation expiration independently of the RSVP deadline:
 * max(receptionEnd + 30 days, now + INVITATION_DEFAULT_VALIDITY_DAYS), so guests
 * can still view venue/travel details after the RSVP deadline passes.
 */
async function resolveDefaultExpirationIso(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  explicitExpiresAt?: string,
): Promise<string> {
  if (explicitExpiresAt) {
    const ms = Date.parse(explicitExpiresAt);
    if (Number.isNaN(ms) || ms <= Date.now() + 60_000) {
      throw Errors.validation('Invitation expiration must be at least 1 minute in the future.', {
        expiresAt: 'Choose a future expiration date.',
      });
    }
    return new Date(ms).toISOString();
  }

  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const { data: events } = await client
    .from('events')
    .select('ends_at')
    .eq('wedding_id', weddingId)
    .order('ends_at', { ascending: false })
    .limit(1);

  const fallbackMs = Date.now() + config.invitationDefaultValidityDays * 86_400_000;
  const latestEndIso = events?.[0]?.ends_at;
  if (latestEndIso) {
    const thirtyDaysPostWedding = Date.parse(latestEndIso) + 30 * 86_400_000;
    if (!Number.isNaN(thirtyDaysPostWedding) && thirtyDaysPostWedding > Date.now() + 86_400_000) {
      return new Date(Math.max(thirtyDaysPostWedding, fallbackMs)).toISOString();
    }
  }
  return new Date(fallbackMs).toISOString();
}

function hydrateGuestSafeWedding(raw: Record<string, unknown>): Record<string, unknown> {
  const content = (raw.content && typeof raw.content === 'object' ? raw.content : {}) as Record<string, unknown>;
  const events = Array.isArray(raw.events) ? (raw.events as Array<Record<string, unknown>>) : [];
  const meals = Array.isArray(raw.meals) ? (raw.meals as Array<Record<string, unknown>>) : [];

  const partnerOneFirst = String(raw.partnerOneFirstName ?? 'Partner One');
  const partnerOneLast = String(raw.partnerOneLastName ?? '');
  const partnerTwoFirst = String(raw.partnerTwoFirstName ?? 'Partner Two');
  const partnerTwoLast = String(raw.partnerTwoLastName ?? '');
  const city = String(raw.city ?? '');
  const region = String(raw.region ?? '');
  const country = String(raw.country ?? '');
  const timeZone = String(raw.timeZone ?? 'UTC');
  const timeZoneLabel = String(raw.timeZoneLabel ?? 'UTC');
  const rsvpDeadline = String(raw.rsvpDeadline ?? new Date(Date.now() + 90 * 86_400_000).toISOString());
  const rsvpEditableUntil = String(raw.rsvpEditableUntil ?? rsvpDeadline);

  const defaultVenue = {
    id: 'venue-primary',
    name: `${city || 'Wedding'} Venue`,
    street: '',
    city,
    region,
    postalCode: '',
    country,
    mapLinks: {
      google: 'https://maps.google.com',
      apple: 'https://maps.apple.com',
    },
  };

  const venues =
    Array.isArray(content.venues) && content.venues.length > 0 ? content.venues : [defaultVenue];
  const firstVenueId = String((venues[0] as Record<string, unknown>)?.id ?? 'venue-primary');

  const ceremonyRow = events.find((e) => e.kind === 'ceremony');
  const receptionRow = events.find((e) => e.kind === 'reception');
  const defaultCeremonyStart = new Date(Date.parse(rsvpDeadline) + 45 * 86_400_000).toISOString();
  const defaultCeremonyEnd = new Date(Date.parse(defaultCeremonyStart) + 3_600_000).toISOString();
  const defaultReceptionStart = new Date(Date.parse(defaultCeremonyEnd) + 1_800_000).toISOString();
  const defaultReceptionEnd = new Date(Date.parse(defaultReceptionStart) + 5 * 3_600_000).toISOString();

  const ceremony = ceremonyRow
    ? {
        id: String(ceremonyRow.id ?? 'ceremony'),
        kind: 'ceremony',
        title: String(ceremonyRow.title ?? 'The Ceremony'),
        description: String(ceremonyRow.description ?? ''),
        venueId: String(ceremonyRow.venueRef ?? firstVenueId),
        ...(ceremonyRow.arrivalTime ? { arrivalTime: String(ceremonyRow.arrivalTime) } : {}),
        start: String(ceremonyRow.startsAt ?? defaultCeremonyStart),
        end: String(ceremonyRow.endsAt ?? defaultCeremonyEnd),
        moments: Array.isArray(ceremonyRow.moments) ? ceremonyRow.moments : [],
        notes: Array.isArray(ceremonyRow.notes) ? ceremonyRow.notes : [],
        ...(ceremonyRow.photographyNote ? { photographyNote: String(ceremonyRow.photographyNote) } : {}),
      }
    : {
        id: 'ceremony',
        kind: 'ceremony',
        title: 'The Ceremony',
        description: 'We look forward to celebrating with you.',
        venueId: firstVenueId,
        start: defaultCeremonyStart,
        end: defaultCeremonyEnd,
        moments: [],
        notes: [],
      };

  const reception = receptionRow
    ? {
        id: String(receptionRow.id ?? 'reception'),
        kind: 'reception',
        title: String(receptionRow.title ?? 'The Reception'),
        description: String(receptionRow.description ?? ''),
        venueId: String(receptionRow.venueRef ?? firstVenueId),
        start: String(receptionRow.startsAt ?? defaultReceptionStart),
        end: String(receptionRow.endsAt ?? defaultReceptionEnd),
        moments: Array.isArray(receptionRow.moments) ? receptionRow.moments : [],
        notes: Array.isArray(receptionRow.notes) ? receptionRow.notes : [],
      }
    : {
        id: 'reception',
        kind: 'reception',
        title: 'The Reception',
        description: 'Dinner, drinks, and dancing to follow.',
        venueId: firstVenueId,
        start: defaultReceptionStart,
        end: defaultReceptionEnd,
        moments: [],
        notes: [],
      };

  const hero = (content.hero && typeof content.hero === 'object' ? content.hero : {}) as Record<string, unknown>;
  const letter = (content.letter && typeof content.letter === 'object' ? content.letter : {}) as Record<string, unknown>;
  const dressCode = (content.dressCode && typeof content.dressCode === 'object' ? content.dressCode : {}) as Record<string, unknown>;
  const transportation = (content.transportation && typeof content.transportation === 'object' ? content.transportation : {}) as Record<string, unknown>;
  const contact = (content.contact && typeof content.contact === 'object' ? content.contact : {}) as Record<string, unknown>;
  const music = (content.music && typeof content.music === 'object' ? content.music : {}) as Record<string, unknown>;

  // Strictly guest-safe projection: ZERO `settings` (`isPublic`, `replyToEmail`, `guestCapacity`, `retentionDays`).
  return {
    id: String(raw.id ?? ''),
    slug: String(raw.slug ?? ''),
    couple: {
      partnerOne: { firstName: partnerOneFirst, lastName: partnerOneLast },
      partnerTwo: { firstName: partnerTwoFirst, lastName: partnerTwoLast },
      monogram: [String(raw.monogramFirst ?? partnerOneFirst.charAt(0).toUpperCase()), String(raw.monogramSecond ?? partnerTwoFirst.charAt(0).toUpperCase())],
    },
    timeZone,
    timeZoneLabel,
    location: { city, region, country },
    hero: {
      kicker: String(hero.kicker ?? 'Together with their families'),
      statement: String(hero.statement ?? `Join ${partnerOneFirst} & ${partnerTwoFirst} to celebrate their wedding.`),
    },
    letter: {
      opening:
        Array.isArray(letter.opening) && letter.opening.length > 0
          ? letter.opening
          : ['Together with our families, we joyfully invite you to celebrate our marriage.'],
      hostLine: String(letter.hostLine ?? `${partnerOneFirst} & ${partnerTwoFirst}`),
    },
    story: Array.isArray(content.story) ? content.story : [],
    venues,
    ceremony,
    reception,
    timeline: Array.isArray(content.timeline) ? content.timeline : [],
    dressCode: {
      name: String(dressCode.name ?? 'Cocktail Attire'),
      summary: String(dressCode.summary ?? ''),
      details: Array.isArray(dressCode.details) ? dressCode.details : [],
      palette: Array.isArray(dressCode.palette) ? dressCode.palette : [],
      paletteNote: String(dressCode.paletteNote ?? ''),
      inspiration: Array.isArray(dressCode.inspiration) ? dressCode.inspiration : [],
    },
    accommodations: Array.isArray(content.accommodations) ? content.accommodations : [],
    transportation: {
      parking: String(transportation.parking ?? ''),
      ...(transportation.valet ? { valet: String(transportation.valet) } : {}),
      shuttles: Array.isArray(transportation.shuttles) ? transportation.shuttles : [],
      rideshare: String(transportation.rideshare ?? ''),
      ...(transportation.accessibility ? { accessibility: String(transportation.accessibility) } : {}),
    },
    registry: Array.isArray(content.registry) ? content.registry : [],
    registryNote: String(content.registryNote ?? ''),
    weddingParty: Array.isArray(content.weddingParty) ? content.weddingParty : [],
    faq: Array.isArray(content.faq) ? content.faq : [],
    contact: {
      name: String(contact.name ?? `${partnerOneFirst} & ${partnerTwoFirst}`),
      role: String(contact.role ?? 'Wedding coordinator'),
      email: String(contact.email ?? 'coordinator@example.test'),
      ...(contact.phone ? { phone: String(contact.phone) } : {}),
      ...(contact.availability ? { availability: String(contact.availability) } : {}),
    },
    music: {
      title: String(music.title ?? ''),
      artist: String(music.artist ?? ''),
      label: String(music.label ?? ''),
      src: typeof music.src === 'string' ? music.src : null,
      licenseNote: String(music.licenseNote ?? ''),
    },
    meals,
    rsvp: {
      deadline: rsvpDeadline,
      editableUntil: rsvpEditableUntil,
      limits: (() => {
        const lim =
          raw.rsvpLimits && typeof raw.rsvpLimits === 'object'
            ? (raw.rsvpLimits as Record<string, unknown>)
            : {};
        return {
          dietary: Number(lim.dietary ?? 240),
          song: Number(lim.song ?? 120),
          artist: Number(lim.artist ?? 120),
          message: Number(lim.message ?? 500),
          plusOneName: Number(lim.plusOneName ?? 80),
        };
      })(),
    },
  };
}

// =============================================================================
// 1. Administrative Invitation Management Operations (AAL2 + RLS + RBAC)
// =============================================================================

export async function listInvitations(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  query: ListInvitationsQuery,
): Promise<AdminInvitationRowView[]> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const includeInactive = query.includeInactive === 'true';

  // Strictly select non-credential columns on `public.invitations`.
  const invQuery = client
    .from('invitations')
    .select(
      'id, household_id, status, sent_at, opened_at, last_reminder_at, last_accessed_at, access_count, delivery_mode, expires_at, revoked_at, revoked_reason, replaced_by_invitation_id, created_at, version',
    )
    .eq('wedding_id', weddingId)
    .order('created_at', { ascending: false });

  if (!includeInactive) {
    invQuery.is('revoked_at', null);
  }

  const [invRes, hhRes, guestsRes, rsvpsRes, mealsSelRes, songsRes, messagesRes] = await Promise.all([
    invQuery,
    client.from('households').select('*').eq('wedding_id', weddingId),
    client
      .from('guests')
      .select('*')
      .eq('wedding_id', weddingId)
      .is('archived_at', null),
    client
      .from('rsvps')
      .select('id, household_id, invitation_id, event_id, guest_id, status, dietary_restrictions, revision, submitted_at, updated_at, updated_by_actor')
      .eq('wedding_id', weddingId),
    client.from('meal_selections').select('rsvp_id, guest_id, meal_option_id').eq('wedding_id', weddingId),
    client.from('song_requests').select('household_id, title, artist').eq('wedding_id', weddingId),
    client.from('guest_messages').select('household_id, body').eq('wedding_id', weddingId),
  ]);

  if (invRes.error || hhRes.error || guestsRes.error) {
    throw Errors.forbidden('Unable to load invitations for this wedding.');
  }

  const rsvpByHh = buildHouseholdRsvpMap({
    rsvps: rsvpsRes.data ?? [],
    guests: guestsRes.data ?? [],
    mealSelections: mealsSelRes.data ?? [],
    songRequests: songsRes.data ?? [],
    guestMessages: messagesRes.data ?? [],
  });

  const hhById = new Map((hhRes.data ?? []).map((h) => [h.id, h]));
  const guestsByHh = new Map<string, typeof guestsRes.data>();
  for (const g of guestsRes.data ?? []) {
    if (g.plus_one_of !== null) continue;
    const arr = guestsByHh.get(g.household_id) ?? [];
    arr.push(g);
    guestsByHh.set(g.household_id, arr);
  }

  const nowMs = Date.now();
  const q = query.q?.trim().toLowerCase() ?? '';

  const rows: AdminInvitationRowView[] = [];
  for (const inv of invRes.data ?? []) {
    const hh = hhById.get(inv.household_id);
    if (!hh) continue;
    const members = guestsByHh.get(hh.id) ?? [];
    const primary = members.find((m) => m.is_primary) ?? members[0];
    if (!primary && !includeInactive) continue;

    const status = inv.status as SafeInvitationRecord['status'];
    const isActive = !inv.revoked_at && Date.parse(inv.expires_at) > nowMs;
    const needsFollowUp =
      isActive &&
      (status === 'delivery_failed' ||
        (status === 'sent' && !!inv.sent_at && nowMs - Date.parse(inv.sent_at) > 7 * 86_400_000) ||
        (status === 'opened' && !!inv.opened_at && nowMs - Date.parse(inv.opened_at) > 5 * 86_400_000));

    if (query.status && query.status !== 'all') {
      if (query.status === 'follow_up' && !needsFollowUp) continue;
      if (query.status !== 'follow_up' && status !== query.status) continue;
    }

    if (q) {
      const hay = [hh.name, hh.salutation, primary?.email ?? '', primary?.first_name ?? '', primary?.last_name ?? '']
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) continue;
    }

    rows.push({
      invitation: {
        id: inv.id,
        householdId: inv.household_id,
        token: '',
        status,
        sentAt: inv.sent_at ?? undefined,
        openedAt: inv.opened_at ?? undefined,
        lastReminderAt: inv.last_reminder_at ?? undefined,
        lastAccessedAt: inv.last_accessed_at ?? undefined,
        accessCount: inv.access_count,
        deliveryMode: (inv.delivery_mode as SafeInvitationRecord['deliveryMode']) ?? undefined,
        expiresAt: inv.expires_at,
        revokedAt: inv.revoked_at ?? undefined,
        revokedReason: inv.revoked_reason ?? undefined,
        replacedByInvitationId: inv.replaced_by_invitation_id ?? undefined,
        createdAt: inv.created_at,
        version: inv.version,
      },
      household: {
        id: hh.id,
        name: hh.name,
        salutation: hh.salutation,
        seatsAllocated: hh.seats_allocated,
        plusOneAllowed: hh.plus_one_allowed,
        tags: hh.tags,
      },
      primaryGuest: primary
        ? {
            id: primary.id,
            householdId: primary.household_id,
            firstName: primary.first_name,
            lastName: primary.last_name,
            email: primary.email ?? undefined,
            phone: primary.phone ?? undefined,
            ageGroup: primary.age_group === 'child' ? 'child' : 'adult',
            isPrimary: primary.is_primary,
            archived: false,
            createdAt: primary.created_at,
          }
        : {
            id: 'none',
            householdId: hh.id,
            firstName: 'No active',
            lastName: 'guests',
            ageGroup: 'adult',
            isPrimary: false,
            archived: false,
            createdAt: hh.created_at,
          },
      guestCount: members.length,
      rsvp: rsvpByHh.get(hh.id) ?? null,
      link: '',
      needsFollowUp,
    });
  }

  return rows;
}

export async function createInvitation(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: CreateInvitationInput,
  logger: Logger,
): Promise<SafeInvitationRecord> {
  const weddingId = assertGuestsManage(principal);
  const invConfig = requireInvitationConfig(config);
  const expiresAt = await resolveDefaultExpirationIso(config, principal, input.expiresAt);

  const invitationId = crypto.randomUUID();
  const rawToken = generateInvitationToken();
  const encrypted = await encryptInvitationToken(rawToken, invConfig.invitationKeyRing, {
    weddingId,
    householdId: input.householdId,
    invitationId,
  });

  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const { data, error } = await client.rpc('create_household_invitation', {
    p_wedding_id: weddingId,
    p_household_id: input.householdId,
    p_token_hash_hex: encrypted.tokenHashHex,
    p_token_ciphertext_b64: encrypted.tokenCiphertextB64,
    p_token_nonce_b64: encrypted.tokenNonceB64,
    p_key_version: encrypted.keyVersion,
    p_expires_at: expiresAt,
    p_actor_name: principal.fullName,
    p_invitation_id: invitationId,
  });

  if (error || !data) {
    if (error?.code === '23505') {
      throw Errors.conflict('This household already has an active invitation. Rotate it to issue a replacement link.');
    }
    if (error?.code === 'P0002') {
      throw Errors.notFound('Household was not found in this wedding.');
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to create invitations for this wedding.');
    }
    if (error?.code === '23514') {
      throw Errors.validation(error.message || 'Household is not eligible for an invitation.');
    }
    throw Errors.dependencyUnavailable('Unable to create invitation.');
  }

  const created = data as unknown as {
    id: string;
    householdId: string;
    status: SafeInvitationRecord['status'];
    expiresAt: string;
    createdAt: string;
    version: number;
  };
  logger.info('invitation.created', {
    weddingId,
    householdId: created.householdId,
    invitationId: created.id,
    keyVersion: encrypted.keyVersion,
  });

  return {
    id: created.id,
    householdId: created.householdId,
    token: '',
    status: created.status,
    expiresAt: created.expiresAt,
    createdAt: created.createdAt,
    version: created.version,
  };
}

export async function bulkCreateInvitations(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: BulkCreateInvitationsInput,
  logger: Logger,
): Promise<BulkCreateInvitationsResult> {
  const weddingId = assertGuestsManage(principal);
  requireInvitationConfig(config);
  const expiresAt = await resolveDefaultExpirationIso(config, principal, input.expiresAt);

  const uniqueIds = Array.from(new Set(input.householdIds));
  const results: BulkCreateInvitationItemResult[] = [];
  let createdCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const householdId of uniqueIds) {
    try {
      const created = await createInvitation(config, principal, { householdId, expiresAt }, logger);
      createdCount += 1;
      results.push({ householdId, status: 'created', invitationId: created.id });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'CONFLICT') {
        skippedCount += 1;
        results.push({ householdId, status: 'skipped', reason: 'Active invitation already exists.' });
      } else {
        failedCount += 1;
        const message = err instanceof Error ? err.message : 'Unable to generate invitation.';
        results.push({ householdId, status: 'failed', reason: message });
      }
    }
  }

  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  await client.from('audit_logs').insert({
    wedding_id: weddingId,
    event_type: 'invitation.bulk_created',
    actor_kind: 'user',
    actor_id: principal.userId,
    actor_name: principal.fullName,
    summary: `Bulk generated ${createdCount} invitation${createdCount === 1 ? '' : 's'} (${skippedCount} skipped, ${failedCount} failed)`,
    metadata: { requestedCount: uniqueIds.length, createdCount, skippedCount, failedCount },
  });

  logger.info('invitation.bulk_created', { weddingId, createdCount, skippedCount, failedCount });
  return { createdCount, skippedCount, failedCount, results };
}

export async function retrieveStableInvitationLink(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  invitationId: string,
  logger: Logger,
): Promise<{ invitationId: string; householdId: string; url: string; expiresAt: string }> {
  const weddingId = assertLinkRetrievalPermission(principal);
  const invConfig = requireInvitationConfig(config);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('retrieve_invitation_credential', {
    p_wedding_id: weddingId,
    p_invitation_id: invitationId,
    p_actor_name: principal.fullName,
  });

  if (error || !data) {
    if (error?.code === '42501') {
      throw Errors.forbidden('Your role is not authorized to retrieve usable invitation links.');
    }
    if (error?.code === 'P0002') {
      throw Errors.notFound('Invitation was not found in this wedding.');
    }
    if (error?.code === '23514') {
      throw Errors.conflict(error.message || 'This invitation is expired or revoked and cannot be copied.');
    }
    throw Errors.dependencyUnavailable('Unable to retrieve invitation link.');
  }

  const cred = data as unknown as {
    id: string;
    weddingId: string;
    householdId: string;
    expiresAt: string;
    keyVersion: number;
    tokenCiphertextB64: string;
    tokenNonceB64: string;
  };

  let rawToken: string;
  try {
    rawToken = await decryptInvitationToken(
      {
        tokenCiphertextB64: cred.tokenCiphertextB64,
        tokenNonceB64: cred.tokenNonceB64,
        keyVersion: cred.keyVersion,
      },
      invConfig.invitationKeyRing,
      {
        weddingId: cred.weddingId,
        householdId: cred.householdId,
        invitationId: cred.id,
      },
    );
  } catch (err) {
    logger.error('invitation.decryption_failed', {
      weddingId,
      invitationId: cred.id,
      keyVersion: cred.keyVersion,
      code: err instanceof InvitationCryptoError ? err.code : 'UNKNOWN',
    });
    throw Errors.dependencyUnavailable('Unable to decrypt the stored invitation credential.');
  }

  const url = buildCanonicalInvitationUrl(invConfig.publicAppOrigin, rawToken);
  logger.info('invitation.link_retrieved', {
    weddingId,
    householdId: cred.householdId,
    invitationId: cred.id,
  });

  return {
    invitationId: cred.id,
    householdId: cred.householdId,
    url,
    expiresAt: cred.expiresAt,
  };
}

export async function revokeInvitation(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  invitationId: string,
  input: RevokeInvitationInput,
  logger: Logger,
): Promise<{ id: string; householdId: string; status: 'revoked'; revokedAt: string; revokedReason?: string }> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('revoke_household_invitation', {
    p_wedding_id: weddingId,
    p_invitation_id: invitationId,
    p_reason: input.reason ?? 'Revoked by team',
    p_actor_name: principal.fullName,
  });

  if (error || !data) {
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to revoke invitations.');
    }
    if (error?.code === 'P0002') {
      throw Errors.notFound('Invitation was not found in this wedding.');
    }
    if (error?.code === '23514') {
      throw Errors.conflict(error.message || 'This invitation has already been revoked or replaced.');
    }
    throw Errors.dependencyUnavailable('Unable to revoke invitation.');
  }

  const result = data as unknown as {
    id: string;
    householdId: string;
    status: 'revoked';
    revokedAt: string;
    revokedReason?: string;
  };
  logger.info('invitation.revoked', { weddingId, householdId: result.householdId, invitationId: result.id });
  return result;
}

export async function rotateInvitation(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  invitationId: string,
  input: RotateInvitationInput,
  logger: Logger,
): Promise<{ previousInvitationId: string; invitation: SafeInvitationRecord }> {
  const weddingId = assertGuestsManage(principal);
  const invConfig = requireInvitationConfig(config);
  const expiresAt = await resolveDefaultExpirationIso(config, principal, input.expiresAt);

  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  // Locate household_id safely via RLS SELECT (non-credential column only) so AAD binds the exact householdId + newInvitationId.
  const { data: existingRow, error: lookupError } = await client
    .from('invitations')
    .select('id, household_id, revoked_at')
    .eq('wedding_id', weddingId)
    .eq('id', invitationId)
    .maybeSingle();

  if (lookupError) {
    throw Errors.forbidden('Unable to verify invitation access.');
  }
  if (!existingRow) {
    throw Errors.notFound('Invitation was not found in this wedding.');
  }
  if (existingRow.revoked_at) {
    throw Errors.conflict('Cannot rotate an invitation that has already been revoked or replaced.');
  }

  const newInvitationId = crypto.randomUUID();
  const rawToken = generateInvitationToken();
  const encrypted = await encryptInvitationToken(rawToken, invConfig.invitationKeyRing, {
    weddingId,
    householdId: existingRow.household_id,
    invitationId: newInvitationId,
  });

  const { data, error } = await client.rpc('rotate_household_invitation', {
    p_wedding_id: weddingId,
    p_invitation_id: invitationId,
    p_token_hash_hex: encrypted.tokenHashHex,
    p_token_ciphertext_b64: encrypted.tokenCiphertextB64,
    p_token_nonce_b64: encrypted.tokenNonceB64,
    p_key_version: encrypted.keyVersion,
    p_expires_at: expiresAt,
    p_reason: input.reason ?? 'Replaced by team',
    p_actor_name: principal.fullName,
    p_new_invitation_id: newInvitationId,
  });

  if (error || !data) {
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to replace invitations.');
    }
    if (error?.code === 'P0002') {
      throw Errors.notFound('Invitation was not found in this wedding.');
    }
    if (error?.code === '23514' || error?.code === '23505') {
      throw Errors.conflict(error.message || 'This invitation was already rotated or revoked by another request.');
    }
    throw Errors.dependencyUnavailable('Unable to rotate invitation.');
  }

  const rotated = data as unknown as {
    previousInvitationId: string;
    invitation: {
      id: string;
      householdId: string;
      status: SafeInvitationRecord['status'];
      expiresAt: string;
      createdAt: string;
      version: number;
    };
  };

  logger.info('invitation.rotated', {
    weddingId,
    householdId: rotated.invitation.householdId,
    previousInvitationId: rotated.previousInvitationId,
    newInvitationId: rotated.invitation.id,
  });

  return {
    previousInvitationId: rotated.previousInvitationId,
    invitation: {
      ...rotated.invitation,
      token: '',
    },
  };
}

export async function sendInvitationDelivery(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  invitationId: string,
  localEmailAdapter: LocalEmailDeliveryAdapter,
  logger: Logger,
) {
  const weddingId = assertCommunicationsSend(principal);
  if (config.appEnv === 'production') {
    throw Errors.notImplemented(
      'Production transactional email delivery via Resend is scheduled for Phase 7. Use Copy Link to share invitations manually.',
    );
  }

  // Retrieve authorized stable link (also verifies tenant scope, active status, expiration & logs retrieval).
  const retrieved = await retrieveStableInvitationLink(config, principal, invitationId, logger);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const [weddingRes, hhRes, guestsRes] = await Promise.all([
    client.from('weddings').select('partner_one_first_name, partner_two_first_name').eq('id', weddingId).single(),
    client.from('households').select('name, salutation').eq('wedding_id', weddingId).eq('id', retrieved.householdId).single(),
    client
      .from('guests')
      .select('first_name, last_name, email, is_primary')
      .eq('wedding_id', weddingId)
      .eq('household_id', retrieved.householdId)
      .is('archived_at', null)
      .is('plus_one_of', null)
      .order('is_primary', { ascending: false }),
  ]);

  const recipient = (guestsRes.data ?? []).find((g) => !!g.email);
  if (!recipient?.email) {
    throw Errors.validation('This household has no guest email address on file. Use Copy Link to share manually.');
  }

  const coupleTitle = weddingRes.data
    ? `${weddingRes.data.partner_one_first_name} & ${weddingRes.data.partner_two_first_name}`
    : 'Your Wedding Invitation';
  const greeting = hhRes.data?.salutation ?? recipient.first_name;

  const delivery = await localEmailAdapter.sendLocalEmail(config, {
    to: recipient.email,
    subject: `[Local Test Delivery] You're invited — ${coupleTitle}`,
    textBody: [
      `Dear ${greeting},`,
      '',
      `You are warmly invited to celebrate with ${coupleTitle}.`,
      '',
      `Open your personal invitation link: ${retrieved.url}`,
      '',
      'Note: Sent via local Mailpit test delivery (not sent externally).',
    ].join('\n'),
  });

  const summary = delivery.delivered
    ? 'Invitation sent via local Mailpit test delivery (not sent externally)'
    : 'Local Mailpit delivery failed (ensure local Supabase Mailpit is running)';

  const { data: recData, error: recError } = await client.rpc('record_invitation_delivery', {
    p_wedding_id: weddingId,
    p_invitation_id: invitationId,
    p_delivery_mode: 'local_mailpit',
    p_succeeded: delivery.delivered,
    p_summary: summary,
    p_actor_name: principal.fullName,
  });

  if (recError || !recData) {
    throw Errors.dependencyUnavailable('Unable to record invitation delivery status.');
  }

  const recorded = recData as unknown as {
    eventId: string;
    eventType: string;
    at: string;
    householdId: string;
    invitationId: string;
    summary: string;
  };

  logger.info('invitation.local_delivery', {
    weddingId,
    invitationId,
    householdId: retrieved.householdId,
    delivered: delivery.delivered,
  });

  return {
    id: recorded.eventId,
    type: recorded.eventType,
    at: recorded.at,
    actor: { kind: 'user' as const, id: principal.userId, name: principal.fullName },
    householdId: recorded.householdId,
    invitationId: recorded.invitationId,
    summary: recorded.summary,
  };
}

export async function getInvitationHistory(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  invitationId: string,
) {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data: inv, error: invErr } = await client
    .from('invitations')
    .select('id, household_id')
    .eq('wedding_id', weddingId)
    .eq('id', invitationId)
    .maybeSingle();

  if (invErr) throw Errors.forbidden('Unable to verify invitation access.');
  if (!inv) throw Errors.notFound('Invitation was not found in this wedding.');

  const { data, error } = await client
    .from('audit_logs')
    .select('id, event_type, occurred_at, actor_kind, actor_id, actor_name, household_id, invitation_id, summary')
    .eq('wedding_id', weddingId)
    .or(`invitation_id.eq.${inv.id},household_id.eq.${inv.household_id}`)
    .order('occurred_at', { ascending: false })
    .limit(50);

  if (error) throw Errors.forbidden('Unable to load invitation history.');

  return (data ?? []).map((e) => ({
    id: e.id,
    type: e.event_type,
    at: e.occurred_at,
    actor:
      e.actor_kind === 'user'
        ? { kind: 'user' as const, id: e.actor_id ?? undefined, name: e.actor_name }
        : e.actor_kind === 'guest'
          ? { kind: 'guest' as const, id: e.actor_id ?? undefined, name: e.actor_name }
          : { kind: 'system' as const, name: e.actor_name || 'System' },
    householdId: e.household_id ?? undefined,
    invitationId: e.invitation_id ?? undefined,
    summary: e.summary,
  }));
}

// =============================================================================
// 2. Guest Invitation Verification & Isolated Guest Session Operations
// =============================================================================

export async function verifyGuestInvitationAndIssueSession(
  config: WorkerConfig,
  rawToken: string,
  logger: Logger,
): Promise<{
  result: GuestAuthorizedResult;
  opaqueGuestSessionId: string;
  guestCsrfToken: string;
  cookieMaxAgeSeconds: number;
}> {
  if (!isValidInvitationTokenFormat(rawToken)) {
    throw Errors.notFound('We couldn’t find this invitation.');
  }

  const tokenHashHex = await hashInvitationTokenHex(rawToken);
  const opaqueGuestSessionId = generateOpaqueSessionId();
  const guestCsrfToken = await deriveGuestCsrfToken(config, opaqueGuestSessionId);
  const [sessionIdHashHex, csrfTokenHashHex] = await Promise.all([
    sha256Hex(opaqueGuestSessionId),
    sha256Hex(guestCsrfToken),
  ]);

  const guestClient = createGuestAccessSupabaseClient(config);
  const { data, error } = await guestClient.rpc('guest_verify_invitation_and_create_session', {
    p_token_hash_hex: tokenHashHex,
    p_session_id_hash_hex: sessionIdHashHex,
    p_csrf_token_hash_hex: csrfTokenHashHex,
    p_session_ttl_seconds: config.guestSessionTtlSeconds,
  });

  if (error || !data) {
    logger.error('guest.invitation_verify_db_error', { code: error?.code ?? 'UNKNOWN' });
    throw Errors.dependencyUnavailable('Unable to verify your invitation right now. Please try again.');
  }

  const payload = data as unknown as {
    status: 'ok' | 'invalid' | 'revoked' | 'replaced' | 'expired' | 'unavailable';
    sessionExpiresAt?: string;
    invitationContext?: GuestAuthorizedResult['invitationContext'];
    weddingRaw?: Record<string, unknown>;
  };

  if (payload.status === 'expired') {
    throw Errors.expired('This invitation link has expired.');
  }
  if (payload.status === 'revoked' || payload.status === 'replaced') {
    throw Errors.revoked('This invitation link is no longer active.');
  }
  if (payload.status !== 'ok' || !payload.invitationContext || !payload.weddingRaw || !payload.sessionExpiresAt) {
    throw Errors.notFound('We couldn’t find this invitation.');
  }

  const cookieMaxAgeSeconds = Math.max(
    60,
    Math.floor((Date.parse(payload.sessionExpiresAt) - Date.now()) / 1000),
  );

  logger.info('guest.invitation_verified', {
    invitationId: payload.invitationContext.invitationId,
    householdId: payload.invitationContext.household.id,
  });

  return {
    result: {
      invitationContext: payload.invitationContext,
      wedding: hydrateGuestSafeWedding(payload.weddingRaw),
      sessionExpiresAt: payload.sessionExpiresAt,
    },
    opaqueGuestSessionId,
    guestCsrfToken,
    cookieMaxAgeSeconds,
  };
}

export async function validateActiveGuestSession(
  config: WorkerConfig,
  rawGuestSessionId: string | null,
): Promise<(GuestAuthorizedResult & { csrfTokenHashHex: string; guestCsrfToken?: string }) | null> {
  if (!isValidOpaqueSessionId(rawGuestSessionId)) {
    return null;
  }

  const sessionIdHashHex = await sha256Hex(rawGuestSessionId);
  const guestClient = createGuestAccessSupabaseClient(config);
  const { data, error } = await guestClient.rpc('guest_session_validate', {
    p_session_id_hash_hex: sessionIdHashHex,
  });

  if (error || !data) {
    throw Errors.dependencyUnavailable('Unable to validate guest session.');
  }

  const payload = data as unknown as {
    status: 'ok' | 'invalid' | 'revoked' | 'replaced' | 'expired' | 'unavailable';
    sessionExpiresAt?: string;
    csrfTokenHashHex?: string;
    invitationContext?: GuestAuthorizedResult['invitationContext'];
    weddingRaw?: Record<string, unknown>;
  };

  if (payload.status === 'expired') {
    throw Errors.expired('This invitation link has expired.');
  }
  if (payload.status === 'revoked' || payload.status === 'replaced') {
    throw Errors.revoked('This invitation link is no longer active.');
  }
  if (
    payload.status !== 'ok' ||
    !payload.invitationContext ||
    !payload.weddingRaw ||
    !payload.sessionExpiresAt ||
    !payload.csrfTokenHashHex
  ) {
    return null;
  }

  const derivedCsrf = config.csrfSigningSecret
    ? await deriveGuestCsrfToken(config, rawGuestSessionId)
    : undefined;

  return {
    invitationContext: payload.invitationContext,
    wedding: hydrateGuestSafeWedding(payload.weddingRaw),
    sessionExpiresAt: payload.sessionExpiresAt,
    csrfTokenHashHex: payload.csrfTokenHashHex,
    guestCsrfToken: derivedCsrf,
  };
}

export async function markGuestInvitationOpened(
  config: WorkerConfig,
  rawGuestSessionId: string | null,
  presentedCsrfToken: string | undefined,
): Promise<{ status: 'ok'; openedAt: string }> {
  const session = await validateActiveGuestSession(config, rawGuestSessionId);
  if (!session || !rawGuestSessionId) {
    throw Errors.unauthenticated('An active guest invitation session is required.');
  }

  const cleanCsrf = (presentedCsrfToken ?? '').trim();
  if (!cleanCsrf) {
    throw Errors.forbidden('Valid guest CSRF token is required.');
  }
  const presentedHash = await sha256Hex(cleanCsrf);
  if (!constantTimeHexEqual(presentedHash, session.csrfTokenHashHex)) {
    throw Errors.forbidden('Valid guest CSRF token is required.');
  }

  const sessionIdHashHex = await sha256Hex(rawGuestSessionId);
  const guestClient = createGuestAccessSupabaseClient(config);
  const { data, error } = await guestClient.rpc('guest_invitation_mark_opened', {
    p_session_id_hash_hex: sessionIdHashHex,
  });

  if (error || !data) {
    throw Errors.dependencyUnavailable('Unable to record invitation open state.');
  }

  const res = data as unknown as { status: string; openedAt?: string };
  if (res.status !== 'ok') {
    throw Errors.revoked('This invitation is no longer active.');
  }
  return { status: 'ok', openedAt: res.openedAt ?? new Date().toISOString() };
}

export async function revokeGuestSession(
  config: WorkerConfig,
  rawGuestSessionId: string | null,
): Promise<void> {
  if (!isValidOpaqueSessionId(rawGuestSessionId)) return;
  const sessionIdHashHex = await sha256Hex(rawGuestSessionId);
  const guestClient = createGuestAccessSupabaseClient(config);
  await guestClient.rpc('guest_session_revoke', {
    p_session_id_hash_hex: sessionIdHashHex,
    p_reason: 'guest_logout',
  });
}
