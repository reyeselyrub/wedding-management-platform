import type { Database } from '../../src/types/database.generated';
import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { WorkerConfig } from '../config/env';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type {
  CreateGuestsRequestInput,
  CreateHouseholdInput,
  ListGuestsQuery,
  MoveGuestHouseholdInput,
  UpdateGuestInput,
  UpdateHouseholdInput,
} from '../schemas/guests';

/**
 * Phase 4A Real Guest & Household Management Service.
 *
 * Security & Integrity Invariants:
 * - Strictly executes through the caller's request-scoped RLS Supabase client
 *   (`authenticated` + AAL2 JWT). ZERO `service_role` bypass.
 * - Never selects credential columns (`token_hash`, `token_ciphertext`,
 *   `token_nonce`, `key_version`) on `public.invitations`.
 * - Multi-record mutations run atomically in PostgreSQL `SECURITY INVOKER` RPCs
 *   (`create_guests_with_household`, `move_guest_to_household`,
 *   `set_household_primary_contact`, `archive_or_restore_guest`, `set_household_plus_one`).
 * - Hard guest deletion is intentionally omitted; soft archival preserves RSVP
 *   history and audit logs while supporting clean restoration.
 */

export interface HouseholdView {
  readonly id: string;
  readonly name: string;
  readonly salutation: string;
  readonly seatsAllocated: number;
  readonly plusOneAllowed: boolean;
  readonly tags: string[];
  readonly activeGuestCount?: number;
  readonly primaryGuestId?: string | null;
}

export interface GuestView {
  readonly id: string;
  readonly householdId: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email?: string;
  readonly phone?: string;
  readonly ageGroup: 'adult' | 'child';
  readonly isPrimary: boolean;
  readonly plusOneOf?: string;
  readonly notes?: string;
  readonly dietaryNotes?: string;
  readonly archived: boolean;
  readonly createdAt: string;
}

export interface GuestRowView {
  readonly guest: GuestView;
  readonly household: HouseholdView;
  readonly invitation: {
    readonly id: string;
    readonly householdId: string;
    readonly token: string;
    readonly status: 'not_sent' | 'sent' | 'opened' | 'rsvp_complete' | 'declined' | 'delivery_failed';
    readonly sentAt?: string;
    readonly openedAt?: string;
    readonly lastReminderAt?: string;
    readonly expiresAt: string;
    readonly revokedAt?: string;
  };
  readonly rsvpStatus: 'pending' | 'attending' | 'declined';
  readonly householdSeatsConfirmed: number;
  readonly mealOptionId?: string;
  readonly mealLabel?: string;
  readonly mealCategory?: string;
  readonly dietary?: string;
  readonly tableId?: string;
  readonly tableName?: string;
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
    throw Errors.forbidden('You do not have permission to manage guests or households for this wedding.');
  }
  return weddingId;
}

const norm = (v?: string | null) => (v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export async function listGuestRows(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  query: ListGuestsQuery,
): Promise<{ rows: GuestRowView[]; total: number }> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const [guestsRes, householdsRes, invsRes, rsvpsRes, mealsSelRes, mealsOptRes, seatsRes, tablesRes] = await Promise.all([
    client.from('guests').select('*').eq('wedding_id', weddingId).order('last_name', { ascending: true }).order('first_name', { ascending: true }),
    client.from('households').select('*').eq('wedding_id', weddingId).order('name', { ascending: true }),
    // Column-safe select ONLY (never requests token_hash / token_ciphertext / token_nonce / key_version)
    client
      .from('invitations')
      .select('id, household_id, status, sent_at, opened_at, last_reminder_at, expires_at, revoked_at')
      .eq('wedding_id', weddingId)
      .is('revoked_at', null),
    client.from('rsvps').select('id, household_id, guest_id, status, dietary_restrictions').eq('wedding_id', weddingId),
    client.from('meal_selections').select('guest_id, meal_option_id').eq('wedding_id', weddingId),
    client.from('meal_options').select('id, label, category').eq('wedding_id', weddingId),
    client.from('seating_assignments').select('guest_id, table_id').eq('wedding_id', weddingId),
    client
      .from('seating_tables')
      .select('id, name')
      .eq('wedding_id', weddingId)
      .is('archived_at', null),
  ]);

  if (guestsRes.error || householdsRes.error) {
    throw Errors.forbidden('Unable to load guests for this wedding.');
  }

  const householdMap = new Map<string, HouseholdView>();
  for (const h of householdsRes.data ?? []) {
    householdMap.set(h.id, {
      id: h.id,
      name: h.name,
      salutation: h.salutation,
      seatsAllocated: h.seats_allocated,
      plusOneAllowed: h.plus_one_allowed,
      tags: h.tags ?? [],
    });
  }

  const invByHousehold = new Map<string, NonNullable<typeof invsRes.data>[number]>();
  for (const inv of invsRes.data ?? []) {
    invByHousehold.set(inv.household_id, inv);
  }

  const rsvpByGuest = new Map<string, { status: 'pending' | 'attending' | 'declined'; dietary?: string }>();
  const attendingCountByHousehold = new Map<string, number>();
  for (const r of rsvpsRes.data ?? []) {
    const prev = rsvpByGuest.get(r.guest_id);
    const nextStatus = r.status as 'pending' | 'attending' | 'declined';
    if (!prev || nextStatus === 'attending') {
      rsvpByGuest.set(r.guest_id, {
        status: nextStatus,
        dietary: r.dietary_restrictions ?? undefined,
      });
    }
  }
  for (const g of guestsRes.data ?? []) {
    if (g.archived_at) continue;
    const r = rsvpByGuest.get(g.id);
    if (r?.status === 'attending') {
      attendingCountByHousehold.set(g.household_id, (attendingCountByHousehold.get(g.household_id) ?? 0) + 1);
    }
  }

  const mealOptionById = new Map<string, { label: string; category: string }>(
    (mealsOptRes.data ?? []).map((m) => [m.id, { label: m.label, category: m.category }]),
  );
  const mealByGuest = new Map<string, string>((mealsSelRes.data ?? []).map((ms) => [ms.guest_id, ms.meal_option_id]));
  const tableNameById = new Map<string, string>((tablesRes.data ?? []).map((t) => [t.id, t.name]));
  const tableByGuest = new Map<string, string>((seatsRes.data ?? []).map((sa) => [sa.guest_id, sa.table_id]));

  const q = (query.q ?? '').trim().toLowerCase();
  const tagFilter = (query.tag ?? '').trim().toLowerCase();

  const allRows: GuestRowView[] = [];
  for (const g of guestsRes.data ?? []) {
    const household = householdMap.get(g.household_id);
    if (!household) continue;
    const archived = g.archived_at !== null;

    if (query.archived === 'true' && !archived) continue;
    if (query.archived === 'false' && archived) continue;
    if (query.householdId && g.household_id !== query.householdId) continue;
    if (tagFilter && !household.tags.some((t) => t.toLowerCase() === tagFilter)) continue;

    const rsvp = rsvpByGuest.get(g.id);
    const rsvpStatus: 'pending' | 'attending' | 'declined' = rsvp?.status ?? 'pending';
    if (query.rsvp !== 'all' && rsvpStatus !== query.rsvp) continue;

    const tableId = tableByGuest.get(g.id);
    const tableName = tableId ? tableNameById.get(tableId) : undefined;
    const mealOptionId = mealByGuest.get(g.id);
    const mealInfo = mealOptionId ? mealOptionById.get(mealOptionId) : undefined;
    const mealLabel = mealInfo?.label;
    const mealCategory = mealInfo?.category;
    const dietary = rsvp?.dietary || g.dietary_notes || undefined;

    if (q) {
      const hay = [
        `${g.first_name} ${g.last_name}`,
        household.name,
        g.email ?? '',
        g.phone ?? '',
        tableName ?? '',
        dietary ?? '',
        g.notes ?? '',
        ...household.tags,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) continue;
    }

    const inv = invByHousehold.get(g.household_id);

    allRows.push({
      guest: {
        id: g.id,
        householdId: g.household_id,
        firstName: g.first_name,
        lastName: g.last_name,
        email: g.email ?? undefined,
        phone: g.phone ?? undefined,
        ageGroup: g.age_group as 'adult' | 'child',
        isPrimary: g.is_primary,
        plusOneOf: g.plus_one_of ?? undefined,
        notes: g.notes ?? undefined,
        dietaryNotes: g.dietary_notes ?? undefined,
        archived,
        createdAt: g.created_at,
      },
      household,
      invitation: inv
        ? {
            id: inv.id,
            householdId: inv.household_id,
            // Invitation tokens are NEVER issued or exposed in Phase 4A (Phase 4B handles encrypted links).
            token: '',
            status: inv.status as GuestRowView['invitation']['status'],
            sentAt: inv.sent_at ?? undefined,
            openedAt: inv.opened_at ?? undefined,
            lastReminderAt: inv.last_reminder_at ?? undefined,
            expiresAt: inv.expires_at,
            revokedAt: inv.revoked_at ?? undefined,
          }
        : {
            id: `pending-${household.id}`,
            householdId: household.id,
            token: '',
            status: 'not_sent',
            expiresAt: '',
          },
      rsvpStatus,
      householdSeatsConfirmed: attendingCountByHousehold.get(g.household_id) ?? 0,
      mealOptionId,
      mealLabel,
      ...(mealCategory ? { mealCategory } : {}),
      dietary,
      tableId,
      tableName,
    });
  }

  const total = allRows.length;
  const start = (query.page - 1) * query.pageSize;
  const rows = allRows.slice(start, start + query.pageSize);
  return { rows, total };
}

export async function listHouseholds(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<HouseholdView[]> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const [hhRes, guestsRes] = await Promise.all([
    client.from('households').select('*').eq('wedding_id', weddingId).order('name', { ascending: true }),
    client
      .from('guests')
      .select('id, household_id, is_primary, archived_at')
      .eq('wedding_id', weddingId)
      .is('archived_at', null),
  ]);

  if (hhRes.error) {
    throw Errors.forbidden('Unable to load households for this wedding.');
  }

  const activeCounts = new Map<string, number>();
  const primaryByHousehold = new Map<string, string>();
  for (const g of guestsRes.data ?? []) {
    activeCounts.set(g.household_id, (activeCounts.get(g.household_id) ?? 0) + 1);
    if (g.is_primary) {
      primaryByHousehold.set(g.household_id, g.id);
    }
  }

  return (hhRes.data ?? []).map((h) => ({
    id: h.id,
    name: h.name,
    salutation: h.salutation,
    seatsAllocated: h.seats_allocated,
    plusOneAllowed: h.plus_one_allowed,
    tags: h.tags ?? [],
    activeGuestCount: activeCounts.get(h.id) ?? 0,
    primaryGuestId: primaryByHousehold.get(h.id) ?? null,
  }));
}

export async function createGuestsWithHousehold(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: CreateGuestsRequestInput,
  logger: Logger,
): Promise<{ household: HouseholdView; guests: GuestView[] }> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  // Check duplicate people within the same request batch.
  const seen = new Set<string>();
  const intraErrors: Record<string, string> = {};
  input.guests.forEach((g, idx) => {
    const key = `${norm(g.firstName)} ${norm(g.lastName)}`;
    if (seen.has(key)) {
      intraErrors[`guest.${idx}.firstName`] = 'This guest is listed twice.';
    }
    seen.add(key);
  });
  if (Object.keys(intraErrors).length > 0) {
    throw Errors.validation('Please check the highlighted fields.', intraErrors);
  }

  // Duplicate check against existing active guests in THIS wedding unless `allowDuplicates: true`.
  if (!input.allowDuplicates) {
    const [existingGuestsRes, existingHouseholdsRes] = await Promise.all([
      client
        .from('guests')
        .select('id, household_id, first_name, last_name, email')
        .eq('wedding_id', weddingId)
        .is('archived_at', null),
      client.from('households').select('id, name').eq('wedding_id', weddingId),
    ]);

    const hhNames = new Map((existingHouseholdsRes.data ?? []).map((h) => [h.id, h.name]));
    const dupes: Record<string, string> = {};
    input.guests.forEach((g, idx) => {
      const targetName = `${norm(g.firstName)} ${norm(g.lastName)}`;
      const targetEmail = norm(g.email);
      const matches = (existingGuestsRes.data ?? []).filter(
        (ex) =>
          `${norm(ex.first_name)} ${norm(ex.last_name)}` === targetName ||
          (!!targetEmail && norm(ex.email) === targetEmail),
      );
      if (matches.length > 0) {
        const who = matches
          .map((m) => `${m.first_name} ${m.last_name} (${hhNames.get(m.household_id) ?? 'existing group'})`)
          .join(', ');
        dupes[`guest.${idx}`] = `Possible duplicate of ${who}.`;
      }
    });

    if (Object.keys(dupes).length > 0) {
      throw Errors.conflict('Some of these guests may already be on your list.', dupes);
    }
  }

  const adults = input.guests.filter((g) => g.ageGroup === 'adult');
  const greetSource = (adults.length > 0 ? adults : input.guests).map((g) => g.firstName.trim());
  const defaultSalutation =
    greetSource.length <= 2
      ? greetSource.join(' & ')
      : `${greetSource.slice(0, -1).join(', ')} & ${greetSource.at(-1)}`;

  const { data, error } = await client.rpc('create_guests_with_household', {
    p_wedding_id: weddingId,
    p_household_id: (input.household.kind === 'existing' ? input.household.householdId : null) as unknown as string,
    p_household_name: (input.household.kind === 'new' ? input.household.name.trim() : null) as unknown as string,
    p_household_salutation: (
      input.household.kind === 'new' ? (input.household.salutation?.trim() || defaultSalutation) : null
    ) as unknown as string,
    p_plus_one_allowed: input.plusOneAllowed,
    p_tags: input.household.kind === 'new' ? input.household.tags : [],
    p_guests: input.guests.map((g) => ({
      firstName: g.firstName.trim(),
      lastName: g.lastName.trim(),
      email: g.email ?? '',
      phone: g.phone ?? '',
      ageGroup: g.ageGroup,
      notes: g.notes ?? '',
      dietaryNotes: g.dietaryNotes ?? g.dietaryRestrictions ?? '',
    })),
    p_actor_name: principal.fullName,
  });

  if (error || !data) {
    if (error?.code === '23505') {
      throw Errors.validation('An invitation group with this name already exists. Choose it from the list instead.', {
        householdName: 'An invitation group with this name already exists.',
      });
    }
    if (error?.code === 'P0002') {
      throw Errors.notFound('Selected household was not found in this wedding.');
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to add guests to this wedding.');
    }
    if (error?.code === '23514') {
      throw Errors.validation(error.message || 'Invalid guest or household details.');
    }
    throw Errors.dependencyUnavailable('Unable to create guests.');
  }

  const result = data as unknown as { household: HouseholdView; guests: GuestView[] };
  logger.info('guests.created', { weddingId, householdId: result.household.id, count: result.guests.length });
  return result;
}

export async function updateGuest(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  guestId: string,
  input: UpdateGuestInput,
  logger: Logger,
): Promise<GuestView> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const patch: Database['public']['Tables']['guests']['Update'] = {};
  if (input.firstName !== undefined) patch.first_name = input.firstName.trim();
  if (input.lastName !== undefined) patch.last_name = input.lastName.trim();
  if (input.email !== undefined) patch.email = input.email?.trim() ? input.email.trim().toLowerCase() : null;
  if (input.phone !== undefined) patch.phone = input.phone?.trim() ? input.phone.trim() : null;
  if (input.ageGroup !== undefined) patch.age_group = input.ageGroup;
  if (input.notes !== undefined) patch.notes = input.notes?.trim() ? input.notes.trim() : null;
  if (input.dietaryNotes !== undefined) patch.dietary_notes = input.dietaryNotes?.trim() ? input.dietaryNotes.trim() : null;

  if (Object.keys(patch).length === 0) {
    throw Errors.validation('No guest changes were supplied.');
  }

  const { data: updated, error } = await client
    .from('guests')
    .update(patch)
    .eq('wedding_id', weddingId)
    .eq('id', guestId)
    .select('*')
    .single();

  if (error || !updated) {
    if (error?.code === 'PGRST116') {
      throw Errors.notFound('Guest was not found in this wedding.');
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to edit this guest.');
    }
    if (error?.code === '23514') {
      throw Errors.validation(error.message || 'Invalid guest update.');
    }
    throw Errors.notFound('Guest was not found in this wedding.');
  }

  await client.from('audit_logs').insert({
    wedding_id: weddingId,
    event_type: 'guest.updated',
    actor_kind: 'user',
    actor_id: principal.userId,
    actor_name: principal.fullName,
    household_id: updated.household_id,
    summary: `Updated details for ${updated.first_name} ${updated.last_name}`,
    metadata: { guestId: updated.id },
  });

  logger.info('guest.updated', { weddingId, guestId: updated.id });

  return {
    id: updated.id,
    householdId: updated.household_id,
    firstName: updated.first_name,
    lastName: updated.last_name,
    email: updated.email ?? undefined,
    phone: updated.phone ?? undefined,
    ageGroup: updated.age_group as 'adult' | 'child',
    isPrimary: updated.is_primary,
    plusOneOf: updated.plus_one_of ?? undefined,
    notes: updated.notes ?? undefined,
    dietaryNotes: updated.dietary_notes ?? undefined,
    archived: updated.archived_at !== null,
    createdAt: updated.created_at,
  };
}

export async function archiveOrRestoreGuest(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  guestId: string,
  archive: boolean,
  logger: Logger,
) {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('archive_or_restore_guest', {
    p_wedding_id: weddingId,
    p_guest_id: guestId,
    p_archive: archive,
    p_actor_name: principal.fullName,
  });

  if (error || !data) {
    if (error?.code === 'P0002') {
      throw Errors.notFound('Guest was not found in this wedding.');
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to archive or restore guests.');
    }
    throw Errors.validation(error?.message || 'Unable to update guest archival status.');
  }

  logger.info(archive ? 'guest.archived' : 'guest.restored', { weddingId, guestId });
  return data as { guestId: string; archived: boolean };
}

export async function createHousehold(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: CreateHouseholdInput,
  logger: Logger,
): Promise<HouseholdView> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const cleanName = input.name.trim();
  const cleanSalutation = input.salutation?.trim() || cleanName;
  const cleanTags = Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean)));

  const { data: created, error } = await client
    .from('households')
    .insert({
      wedding_id: weddingId,
      name: cleanName,
      salutation: cleanSalutation,
      seats_allocated: input.seatsAllocated,
      plus_one_allowed: input.plusOneAllowed,
      tags: cleanTags,
    })
    .select('*')
    .single();

  if (error || !created) {
    if (error?.code === '23505') {
      throw Errors.conflict('A household with this name already exists in this wedding.', {
        name: 'A household with this name already exists.',
      });
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to create households.');
    }
    throw Errors.validation(error?.message || 'Unable to create household.');
  }

  await client.from('audit_logs').insert({
    wedding_id: weddingId,
    event_type: 'household.created',
    actor_kind: 'user',
    actor_id: principal.userId,
    actor_name: principal.fullName,
    household_id: created.id,
    summary: `Created household ${created.name}`,
    metadata: { plusOneAllowed: created.plus_one_allowed, seatsAllocated: created.seats_allocated },
  });

  logger.info('household.created', { weddingId, householdId: created.id });

  return {
    id: created.id,
    name: created.name,
    salutation: created.salutation,
    seatsAllocated: created.seats_allocated,
    plusOneAllowed: created.plus_one_allowed,
    tags: created.tags ?? [],
    activeGuestCount: 0,
    primaryGuestId: null,
  };
}

export async function updateHousehold(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  householdId: string,
  input: UpdateHouseholdInput,
  logger: Logger,
): Promise<HouseholdView> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const patch: Database['public']['Tables']['households']['Update'] = {};
  if (input.name !== undefined) patch.name = input.name.trim();
  if (input.salutation !== undefined) patch.salutation = input.salutation.trim();
  if (input.seatsAllocated !== undefined) patch.seats_allocated = input.seatsAllocated;
  if (input.tags !== undefined) patch.tags = Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean)));

  if (Object.keys(patch).length > 0) {
    const { error } = await client
      .from('households')
      .update(patch)
      .eq('wedding_id', weddingId)
      .eq('id', householdId)
      .select('id')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw Errors.conflict('A household with this name already exists in this wedding.', {
          name: 'A household with this name already exists.',
        });
      }
      if (error.code === '42501') {
        throw Errors.forbidden('You do not have permission to update this household.');
      }
      throw Errors.notFound('Household was not found in this wedding.');
    }

    await client.from('audit_logs').insert({
      wedding_id: weddingId,
      event_type: 'household.updated',
      actor_kind: 'user',
      actor_id: principal.userId,
      actor_name: principal.fullName,
      household_id: householdId,
      summary: 'Updated household details',
      metadata: { fields: Object.keys(patch) },
    });
  }

  if (input.primaryGuestId) {
    const { error: primErr } = await client.rpc('set_household_primary_contact', {
      p_wedding_id: weddingId,
      p_household_id: householdId,
      p_guest_id: input.primaryGuestId,
      p_actor_name: principal.fullName,
    });
    if (primErr) {
      if (primErr.code === 'P0002') throw Errors.notFound('Household was not found.');
      if (primErr.code === '23514') throw Errors.validation(primErr.message);
      throw Errors.forbidden('Unable to update primary contact.');
    }
  }

  const all = await listHouseholds(config, principal);
  const updated = all.find((h) => h.id === householdId);
  if (!updated) throw Errors.notFound('Household was not found in this wedding.');

  logger.info('household.updated', { weddingId, householdId });
  return updated;
}

export async function moveGuestBetweenHouseholds(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  guestId: string,
  input: MoveGuestHouseholdInput,
  logger: Logger,
) {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  let targetHouseholdId: string;
  let makePrimary = false;
  let createdSplitHouseholdId: string | null = null;

  if ('splitToNewHousehold' in input) {
    const created = await createHousehold(
      config,
      principal,
      {
        name: input.splitToNewHousehold.name,
        salutation: input.splitToNewHousehold.salutation,
        seatsAllocated: 1 + (input.splitToNewHousehold.plusOneAllowed ? 1 : 0),
        plusOneAllowed: input.splitToNewHousehold.plusOneAllowed ?? false,
        tags: input.splitToNewHousehold.tags ?? [],
      },
      logger,
    );
    targetHouseholdId = created.id;
    createdSplitHouseholdId = created.id;
    makePrimary = true;
  } else {
    targetHouseholdId = input.targetHouseholdId;
    makePrimary = input.makePrimary ?? false;
  }

  const { data, error } = await client.rpc('move_guest_to_household', {
    p_wedding_id: weddingId,
    p_guest_id: guestId,
    p_target_household_id: targetHouseholdId,
    p_make_primary: makePrimary,
    p_actor_name: principal.fullName,
  });

  if (error || !data) {
    if (createdSplitHouseholdId) {
      // Compensate newly created split household if the move itself was rejected.
      await client.from('households').delete().eq('wedding_id', weddingId).eq('id', createdSplitHouseholdId);
    }
    if (error?.code === 'P0002') {
      throw Errors.notFound('Guest or target household was not found in this wedding.');
    }
    if (error?.code === '23514') {
      throw Errors.conflict(error.message || 'This guest cannot be moved to the selected household.');
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to move guests between households.');
    }
    throw Errors.dependencyUnavailable('Unable to move guest to the selected household.');
  }

  const rpcResult = data as unknown as {
    status: string;
    guestId: string;
    sourceHouseholdId?: string;
    targetHouseholdId: string;
  };

  const [{ data: updatedGuestRow }, allHouseholds] = await Promise.all([
    client.from('guests').select('*').eq('wedding_id', weddingId).eq('id', guestId).single(),
    listHouseholds(config, principal),
  ]);

  const sourceHousehold = allHouseholds.find((h) => h.id === rpcResult.sourceHouseholdId);
  const targetHousehold = allHouseholds.find((h) => h.id === targetHouseholdId);

  logger.info('guest.moved_household', { weddingId, guestId, targetHouseholdId });
  return {
    ...rpcResult,
    guest: updatedGuestRow
      ? {
          id: updatedGuestRow.id,
          householdId: updatedGuestRow.household_id,
          firstName: updatedGuestRow.first_name,
          lastName: updatedGuestRow.last_name,
          email: updatedGuestRow.email ?? undefined,
          phone: updatedGuestRow.phone ?? undefined,
          ageGroup: updatedGuestRow.age_group === 'child' ? ('child' as const) : ('adult' as const),
          isPrimary: updatedGuestRow.is_primary,
          plusOneOf: updatedGuestRow.plus_one_of ?? undefined,
          notes: updatedGuestRow.notes ?? undefined,
          dietaryNotes: updatedGuestRow.dietary_notes ?? undefined,
          archived: updatedGuestRow.archived_at !== null,
          createdAt: updatedGuestRow.created_at,
        }
      : undefined,
    sourceHousehold,
    targetHousehold,
  };
}

export async function setHouseholdPlusOne(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  householdId: string,
  allowed: boolean,
  logger: Logger,
): Promise<HouseholdView> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { error } = await client.rpc('set_household_plus_one', {
    p_wedding_id: weddingId,
    p_household_id: householdId,
    p_allowed: allowed,
  });

  if (error) {
    if (error.code === 'P0002') {
      throw Errors.notFound('Household was not found in this wedding.');
    }
    if (error.code === '23514') {
      throw Errors.conflict(error.message || 'Cannot revoke plus-one permission while a plus-one is confirmed.');
    }
    if (error.code === '42501') {
      throw Errors.forbidden('You do not have permission to update plus-one allowances.');
    }
    throw Errors.dependencyUnavailable('Unable to update plus-one allowance.');
  }

  // Recalculate seats_allocated to reflect active non-plus-one guests + new plus-one seat.
  const { count } = await client
    .from('guests')
    .select('id', { count: 'exact', head: true })
    .eq('wedding_id', weddingId)
    .eq('household_id', householdId)
    .is('archived_at', null)
    .is('plus_one_of', null);

  const nextSeats = Math.min(20, Math.max(1, (count ?? 0) + (allowed ? 1 : 0)));
  await client
    .from('households')
    .update({ seats_allocated: nextSeats })
    .eq('wedding_id', weddingId)
    .eq('id', householdId);

  await client.from('audit_logs').insert({
    wedding_id: weddingId,
    event_type: 'plusone.permission_changed',
    actor_kind: 'user',
    actor_id: principal.userId,
    actor_name: principal.fullName,
    household_id: householdId,
    summary: allowed ? 'Plus-one allowed' : 'Plus-one removed',
    metadata: { allowed, seatsAllocated: nextSeats },
  });

  const all = await listHouseholds(config, principal);
  const updated = all.find((h) => h.id === householdId);
  if (!updated) throw Errors.notFound('Household was not found in this wedding.');

  logger.info('household.plus_one_updated', { weddingId, householdId, allowed });
  return updated;
}

export async function getHouseholdHistory(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  householdId: string,
) {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data: hhRow, error: hhError } = await client
    .from('households')
    .select('id')
    .eq('wedding_id', weddingId)
    .eq('id', householdId)
    .maybeSingle();

  if (hhError) {
    throw Errors.forbidden('Unable to verify household access.');
  }
  if (!hhRow) {
    throw Errors.notFound('Household was not found in this wedding.');
  }

  const { data, error } = await client
    .from('audit_logs')
    .select('id, event_type, occurred_at, actor_kind, actor_id, actor_name, household_id, summary')
    .eq('wedding_id', weddingId)
    .eq('household_id', householdId)
    .order('occurred_at', { ascending: false })
    .limit(50);

  if (error) {
    throw Errors.forbidden('Unable to load household history.');
  }

  return (data ?? []).map((e) => ({
    id: e.id,
    type: e.event_type,
    at: e.occurred_at,
    actor:
      e.actor_kind === 'user'
        ? { kind: 'user', userId: e.actor_id ?? '', name: e.actor_name }
        : e.actor_kind === 'guest'
          ? { kind: 'guest', name: e.actor_name }
          : { kind: 'system' },
    householdId: e.household_id ?? undefined,
    summary: e.summary,
  }));
}
