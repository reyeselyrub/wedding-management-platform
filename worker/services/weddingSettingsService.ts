import type { Json } from '../../src/types/database.generated';
import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { WorkerConfig } from '../config/env';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type { PatchWeddingSettingsInput, UpdateWeddingPayloadInput } from '../schemas/weddingSettings';

/**
 * Phase 4A Real Wedding Settings & Content Service.
 *
 * Security invariants:
 * - Strictly executes through the caller's request-scoped RLS Supabase client
 *   (`authenticated` + verified AAL2 JWT). ZERO `service_role` bypass.
 * - Never exposes private wedding settings (`isPublic`, `replyToEmail`,
 *   `guestCapacity`, `retentionDaysAfterWedding`) through public endpoints.
 * - Enforces `website.edit` (`owner`, `partner`, `planner`) for general wedding
 *   settings/schedule/content, and `settings.manage` (`owner` ONLY) for privacy
 *   (`isPublic`) and Reply-To email (`replyToEmail`)—backed independently by
 *   PostgreSQL trigger `app_security.enforce_wedding_settings_rules()`.
 */

export interface HydratedWeddingSettings {
  readonly isPublic: boolean;
  readonly guestCapacity: number | null;
  readonly replyToEmail: string | null;
  readonly replyToVerifiedAt: string | null;
  readonly retentionDaysAfterWedding: number;
  readonly version: number;
  readonly updatedAt: string;
}

export interface HydratedWeddingResponse {
  readonly id: string;
  readonly slug: string;
  readonly couple: {
    partnerOne: { firstName: string; lastName: string };
    partnerTwo: { firstName: string; lastName: string };
    monogram: [string, string];
  };
  readonly timeZone: string;
  readonly timeZoneLabel: string;
  readonly location: { city: string; region: string; country: string };
  readonly hero: { kicker: string; statement: string };
  readonly letter: { opening: string[]; hostLine: string };
  readonly story: unknown[];
  readonly venues: Array<{
    id: string;
    name: string;
    space?: string;
    street: string;
    city: string;
    region: string;
    postalCode: string;
    country: string;
    mapLinks: { google: string; apple: string };
  }>;
  readonly ceremony: {
    id: string;
    kind: 'ceremony';
    title: string;
    description: string;
    venueId: string;
    arrivalTime?: string;
    start: string;
    end: string;
    moments: Array<{ label: string; time: string }>;
    notes: string[];
    photographyNote?: string;
  };
  readonly reception: {
    id: string;
    kind: 'reception';
    title: string;
    description: string;
    venueId: string;
    start: string;
    end: string;
    moments: Array<{ label: string; time: string }>;
    notes: string[];
  };
  readonly timeline: unknown[];
  readonly dressCode: Record<string, unknown>;
  readonly accommodations: unknown[];
  readonly transportation: Record<string, unknown>;
  readonly registry: unknown[];
  readonly weddingParty: unknown[];
  readonly faq: unknown[];
  readonly contact: { name: string; role: string; email: string; phone?: string; availability?: string };
  readonly music: Record<string, unknown>;
  readonly meals: Array<{
    id: string;
    label: string;
    description: string;
    category: string;
    childrenOnly?: boolean;
    active?: boolean;
  }>;
  readonly rsvp: {
    deadline: string;
    editableUntil: string;
    limits: {
      dietary: number;
      song: number;
      artist: number;
      message: number;
      plusOneName: number;
    };
  };
  readonly settings: HydratedWeddingSettings;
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

function defaultIsoAfter(baseIso: string, addHours: number): string {
  const base = new Date(baseIso).getTime();
  const safe = Number.isNaN(base) ? Date.now() + 90 * 86_400_000 : base;
  return new Date(safe + addHours * 3_600_000).toISOString();
}

export async function getAuthenticatedWedding(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<HydratedWeddingResponse> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const [weddingRes, settingsRes, contentRes, eventsRes, mealsRes] = await Promise.all([
    client.from('weddings').select('*').eq('id', weddingId).single(),
    client.from('wedding_settings').select('*').eq('wedding_id', weddingId).single(),
    client.from('website_content').select('content, version, updated_at').eq('wedding_id', weddingId).maybeSingle(),
    client.from('events').select('*').eq('wedding_id', weddingId).order('sort_order', { ascending: true }),
    client.from('meal_options').select('*').eq('wedding_id', weddingId).order('sort_order', { ascending: true }),
  ]);

  if (weddingRes.error || !weddingRes.data || settingsRes.error || !settingsRes.data) {
    throw Errors.forbidden('Wedding settings could not be loaded for your active wedding.');
  }

  const w = weddingRes.data;
  const s = settingsRes.data;
  const rawContent = ((contentRes.data?.content as Record<string, unknown> | null) ?? {}) as Record<string, unknown>;
  const events = eventsRes.data ?? [];

  const ceremonyRow = events.find((e) => e.kind === 'ceremony');
  const receptionRow = events.find((e) => e.kind === 'reception');

  // Default future ceremony/reception dates relative to rsvp_deadline (+30d) if not yet saved in `events`.
  const defaultCeremonyStart = defaultIsoAfter(s.rsvp_deadline, 30 * 24);
  const defaultCeremonyEnd = defaultIsoAfter(defaultCeremonyStart, 1);
  const defaultReceptionStart = defaultIsoAfter(defaultCeremonyStart, 2);
  const defaultReceptionEnd = defaultIsoAfter(defaultReceptionStart, 5);

  const rawVenues = Array.isArray(rawContent.venues) ? (rawContent.venues as HydratedWeddingResponse['venues']) : [];
  const defaultVenue = {
    id: 'venue-main',
    name: `${w.city} Venue`,
    street: '',
    city: w.city,
    region: w.region,
    postalCode: '',
    country: w.country,
    mapLinks: {
      google: 'https://maps.google.com',
      apple: 'https://maps.apple.com',
    },
  };
  const venues = rawVenues.length > 0 ? rawVenues : [defaultVenue];

  const rawHero = (rawContent.hero as { kicker?: string; statement?: string } | undefined) ?? {};
  const rawLetter = (rawContent.letter as { opening?: string[]; hostLine?: string } | undefined) ?? {};
  const rawContact =
    (rawContent.contact as { name?: string; role?: string; email?: string; phone?: string; availability?: string } | undefined) ??
    {};

  const coupleTitle = `${w.partner_one_first_name} & ${w.partner_two_first_name}`;

  return {
    id: w.id,
    slug: w.slug,
    couple: {
      partnerOne: { firstName: w.partner_one_first_name, lastName: w.partner_one_last_name },
      partnerTwo: { firstName: w.partner_two_first_name, lastName: w.partner_two_last_name },
      monogram: [w.monogram_one, w.monogram_two],
    },
    timeZone: w.time_zone,
    timeZoneLabel: w.time_zone_label,
    location: {
      city: w.city,
      region: w.region,
      country: w.country,
    },
    hero: {
      kicker: rawHero.kicker ?? 'Save the date',
      statement: rawHero.statement ?? `Together with their families, ${coupleTitle} invite you to celebrate their wedding.`,
    },
    letter: {
      opening: Array.isArray(rawLetter.opening) ? rawLetter.opening : ['We look forward to celebrating with you.'],
      hostLine: rawLetter.hostLine ?? `Together with their families · ${w.city}, ${w.country}`,
    },
    story: Array.isArray(rawContent.story) ? rawContent.story : [],
    venues,
    ceremony: {
      id: ceremonyRow?.id ?? 'ceremony',
      kind: 'ceremony',
      title: ceremonyRow?.title ?? 'The Ceremony',
      description: ceremonyRow?.description ?? '',
      venueId: ceremonyRow?.venue_ref ?? venues[0]!.id,
      ...(ceremonyRow?.arrival_time ? { arrivalTime: ceremonyRow.arrival_time } : {}),
      start: ceremonyRow?.starts_at ?? defaultCeremonyStart,
      end: ceremonyRow?.ends_at ?? defaultCeremonyEnd,
      moments: Array.isArray(ceremonyRow?.moments) ? (ceremonyRow.moments as Array<{ label: string; time: string }>) : [],
      notes: Array.isArray(ceremonyRow?.notes) ? ceremonyRow.notes : [],
      ...(ceremonyRow?.photography_note ? { photographyNote: ceremonyRow.photography_note } : {}),
    },
    reception: {
      id: receptionRow?.id ?? 'reception',
      kind: 'reception',
      title: receptionRow?.title ?? 'The Reception',
      description: receptionRow?.description ?? '',
      venueId: receptionRow?.venue_ref ?? venues[0]!.id,
      start: receptionRow?.starts_at ?? defaultReceptionStart,
      end: receptionRow?.ends_at ?? defaultReceptionEnd,
      moments: Array.isArray(receptionRow?.moments) ? (receptionRow.moments as Array<{ label: string; time: string }>) : [],
      notes: Array.isArray(receptionRow?.notes) ? receptionRow.notes : [],
    },
    timeline: Array.isArray(rawContent.timeline) ? rawContent.timeline : [],
    dressCode: (() => {
      const dc = (rawContent.dressCode && typeof rawContent.dressCode === 'object'
        ? rawContent.dressCode
        : {}) as Record<string, unknown>;
      return {
        name: String(dc.name ?? 'Formal attire'),
        summary: String(dc.summary ?? ''),
        details: Array.isArray(dc.details) ? dc.details : [],
        palette: Array.isArray(dc.palette) ? dc.palette : [],
        paletteNote: String(dc.paletteNote ?? ''),
        inspiration: Array.isArray(dc.inspiration) ? dc.inspiration : [],
      };
    })(),
    accommodations: Array.isArray(rawContent.accommodations) ? rawContent.accommodations : [],
    transportation: (() => {
      const tr = (rawContent.transportation && typeof rawContent.transportation === 'object'
        ? rawContent.transportation
        : {}) as Record<string, unknown>;
      return {
        parking: String(tr.parking ?? ''),
        ...(tr.valet ? { valet: String(tr.valet) } : {}),
        shuttles: Array.isArray(tr.shuttles) ? tr.shuttles : [],
        rideshare: String(tr.rideshare ?? ''),
        ...(tr.accessibility ? { accessibility: String(tr.accessibility) } : {}),
      };
    })(),
    registry: Array.isArray(rawContent.registry) ? rawContent.registry : [],
    weddingParty: Array.isArray(rawContent.weddingParty) ? rawContent.weddingParty : [],
    faq: Array.isArray(rawContent.faq) ? rawContent.faq : [],
    contact: {
      name: rawContact.name ?? principal.fullName,
      role: rawContact.role ?? 'Wedding Contact',
      email: rawContact.email ?? s.reply_to_email ?? principal.email,
      ...(rawContact.phone ? { phone: rawContact.phone } : {}),
      ...(rawContact.availability ? { availability: rawContact.availability } : {}),
    },
    music: (rawContent.music as Record<string, unknown>) ?? {
      title: '',
      artist: '',
      label: '',
      src: null,
      licenseNote: '',
    },
    meals: (mealsRes.data ?? []).map((m) => ({
      id: m.id,
      label: m.label,
      description: m.description,
      category: m.category,
      childrenOnly: m.children_only,
      active: m.active,
    })),
    rsvp: {
      deadline: s.rsvp_deadline,
      editableUntil: s.rsvp_editable_until,
      limits: {
        dietary: s.max_dietary_length,
        song: s.max_song_title_length,
        artist: s.max_song_artist_length,
        message: s.max_message_length,
        plusOneName: s.max_plus_one_name_length,
      },
    },
    settings: {
      isPublic: s.is_public,
      guestCapacity: s.guest_capacity ?? null,
      replyToEmail: s.reply_to_email ?? null,
      replyToVerifiedAt: s.reply_to_verified_at ?? null,
      retentionDaysAfterWedding: s.retention_days_after_wedding,
      version: w.version,
      updatedAt: w.updated_at,
    },
  };
}

export async function updateAuthenticatedWedding(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  payload: UpdateWeddingPayloadInput,
  logger: Logger,
): Promise<HydratedWeddingResponse> {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'website.edit') && !roleHasPermission(principal.role, 'settings.manage')) {
    throw Errors.forbidden('You do not have permission to update wedding settings.');
  }

  const current = await getAuthenticatedWedding(config, principal);

  // Enforce owner-only (`settings.manage`) changes to privacy & Reply-To independently before hitting DB trigger.
  const wantsPrivacyChange =
    payload.settings?.isPublic !== undefined && payload.settings.isPublic !== current.settings.isPublic;
  const normalizedReplyTo =
    payload.settings?.replyToEmail === undefined
      ? undefined
      : payload.settings.replyToEmail?.trim()
        ? payload.settings.replyToEmail.trim().toLowerCase()
        : null;
  const wantsReplyToChange =
    normalizedReplyTo !== undefined && normalizedReplyTo !== (current.settings.replyToEmail ?? null);

  if ((wantsPrivacyChange || wantsReplyToChange) && !roleHasPermission(principal.role, 'settings.manage')) {
    throw Errors.forbidden('Only the wedding owner may change wedding visibility or Reply-To email settings.');
  }

  const contentBlob = {
    hero: payload.hero,
    letter: payload.letter,
    story: payload.story,
    venues: payload.venues,
    timeline: payload.timeline,
    dressCode: payload.dressCode,
    accommodations: payload.accommodations,
    transportation: payload.transportation,
    registry: payload.registry,
    weddingParty: payload.weddingParty,
    faq: payload.faq,
    contact: payload.contact,
    ...(payload.music ? { music: payload.music } : {}),
  };

  const eventsPayload = [
    {
      kind: 'ceremony',
      title: payload.ceremony.title,
      description: payload.ceremony.description,
      venueRef: payload.ceremony.venueId,
      arrivalTime: payload.ceremony.arrivalTime ?? null,
      startsAt: payload.ceremony.start,
      endsAt: payload.ceremony.end,
      moments: payload.ceremony.moments,
      notes: payload.ceremony.notes,
      photographyNote: payload.ceremony.photographyNote ?? null,
    },
    {
      kind: 'reception',
      title: payload.reception.title,
      description: payload.reception.description,
      venueRef: payload.reception.venueId,
      arrivalTime: null,
      startsAt: payload.reception.start,
      endsAt: payload.reception.end,
      moments: payload.reception.moments,
      notes: payload.reception.notes,
      photographyNote: null,
    },
  ];

  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const resolvedGuestCapacity =
    payload.settings?.guestCapacity === undefined ? current.settings.guestCapacity : payload.settings.guestCapacity;
  const { error } = await client.rpc('update_wedding_settings_atomic', {
    p_wedding_id: weddingId,
    p_partner_one_first_name: payload.couple.partnerOne.firstName,
    p_partner_one_last_name: payload.couple.partnerOne.lastName,
    p_partner_two_first_name: payload.couple.partnerTwo.firstName,
    p_partner_two_last_name: payload.couple.partnerTwo.lastName,
    p_city: payload.location.city,
    p_region: payload.location.region,
    p_country: payload.location.country,
    p_time_zone: payload.timeZone,
    p_time_zone_label: payload.timeZoneLabel,
    p_rsvp_deadline: payload.rsvp.deadline,
    p_rsvp_editable_until: payload.rsvp.editableUntil,
    p_guest_capacity: resolvedGuestCapacity as unknown as number,
    p_is_public: wantsPrivacyChange ? payload.settings!.isPublic! : undefined,
    p_reply_to_email: wantsReplyToChange ? (normalizedReplyTo ?? '') : undefined,
    p_content: contentBlob as unknown as Json,
    p_events: eventsPayload as unknown as Json,
    p_actor_name: principal.fullName,
  });

  if (error) {
    if (error.code === '42501') {
      throw Errors.forbidden('You do not have permission to perform this wedding settings update.');
    }
    if (error.code === '23514' || error.code === '22P02') {
      throw Errors.validation(error.message || 'Invalid wedding settings values.');
    }
    throw Errors.dependencyUnavailable('Unable to save wedding settings.');
  }

  logger.info('wedding.settings_updated', { weddingId, actorId: principal.userId });
  return getAuthenticatedWedding(config, principal);
}

export async function patchAuthenticatedWeddingSettings(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  patch: PatchWeddingSettingsInput,
  logger: Logger,
): Promise<HydratedWeddingResponse> {
  const current = await getAuthenticatedWedding(config, principal);

  const merged: UpdateWeddingPayloadInput = {
    couple: {
      partnerOne: {
        firstName: patch.partnerOneFirstName ?? current.couple.partnerOne.firstName,
        lastName: patch.partnerOneLastName ?? current.couple.partnerOne.lastName,
      },
      partnerTwo: {
        firstName: patch.partnerTwoFirstName ?? current.couple.partnerTwo.firstName,
        lastName: patch.partnerTwoLastName ?? current.couple.partnerTwo.lastName,
      },
      monogram: current.couple.monogram,
    },
    timeZone: patch.timeZone ?? current.timeZone,
    timeZoneLabel: patch.timeZoneLabel ?? current.timeZoneLabel,
    location: {
      city: patch.city ?? current.location.city,
      region: patch.region ?? current.location.region,
      country: patch.country ?? current.location.country,
    },
    hero: current.hero,
    letter: current.letter,
    story: current.story as Record<string, unknown>[],
    venues: current.venues,
    ceremony: current.ceremony,
    reception: current.reception,
    timeline: current.timeline as Record<string, unknown>[],
    dressCode: current.dressCode,
    accommodations: current.accommodations as Record<string, unknown>[],
    transportation: current.transportation,
    registry: current.registry as Record<string, unknown>[],
    weddingParty: current.weddingParty as Record<string, unknown>[],
    faq: current.faq as Record<string, unknown>[],
    contact: {
      ...current.contact,
      ...(patch.contactEmail !== undefined ? { email: patch.contactEmail } : {}),
      ...(patch.contactName !== undefined ? { name: patch.contactName } : {}),
      ...(patch.contactPhone !== undefined ? { phone: patch.contactPhone } : {}),
    },
    music: current.music,
    rsvp: {
      deadline: patch.rsvpDeadline ?? current.rsvp.deadline,
      editableUntil: patch.rsvpEditableUntil ?? current.rsvp.editableUntil,
      limits: current.rsvp.limits,
    },
    settings: {
      guestCapacity: patch.guestCapacity !== undefined ? patch.guestCapacity : current.settings.guestCapacity,
      ...(patch.isPublic !== undefined ? { isPublic: patch.isPublic } : {}),
      ...(patch.replyToEmail !== undefined ? { replyToEmail: patch.replyToEmail } : {}),
    },
  };

  if (new Date(merged.rsvp.deadline).getTime() >= new Date(merged.ceremony.start).getTime()) {
    throw Errors.validation('The RSVP deadline must be before the ceremony starts.', {
      rsvpDeadline: 'The RSVP deadline must be before the ceremony starts.',
    });
  }
  if (new Date(merged.rsvp.editableUntil).getTime() < new Date(merged.rsvp.deadline).getTime()) {
    throw Errors.validation('RSVP editing cannot close before the RSVP deadline.', {
      rsvpEditableUntil: 'RSVP editing cannot close before the RSVP deadline.',
    });
  }

  return updateAuthenticatedWedding(config, principal, merged, logger);
}
