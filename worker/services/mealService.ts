import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { WorkerConfig } from '../config/env';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type {
  CreateMealOptionInput,
  MealCategoryValue,
  ReorderMealOptionsInput,
  UpdateMealOptionInput,
} from '../schemas/meals';

/**
 * Phase 6A Real Meal Management, Menu Configuration & Catering Summary Service.
 *
 * Security & Integrity Invariants:
 * - Strictly executes through the caller's request-scoped AAL2 RLS Supabase
 *   client (`authenticated`). ZERO `service_role` bypass.
 * - Menu mutations require `website.edit` (`owner`, `partner`, `planner`);
 *   deleting an in-use option with reassignment/clear additionally requires
 *   `rsvps.manage` (enforced inside PostgreSQL `delete_meal_option_atomic`).
 * - Catering counts are derived strictly from active, attending guest RSVPs
 *   (members + confirmed plus-ones). Declined, pending, and archived guests
 *   are never counted in confirmed catering quantities.
 * - Multi-event rows are deduplicated per guest so no guest or plus-one is
 *   ever double-counted in catering totals.
 * - Private dietary restrictions are restricted to AAL2 wedding team members
 *   and are NEVER written to application logs or audit metadata.
 */

export const MEAL_CATEGORY_LABELS: Record<MealCategoryValue, string> = {
  chicken: 'Chicken',
  beef: 'Beef',
  fish: 'Fish',
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
  kids: 'Kids meal',
  other: 'Other',
};

export interface MealOptionView {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category: MealCategoryValue;
  readonly childrenOnly: boolean;
  readonly active: boolean;
  readonly sortOrder?: number;
  readonly version?: number;
  readonly archivedAt?: string | null;
}

export interface MealOptionWithUsageView extends MealOptionView {
  readonly selections: number;
}

export interface MealSummaryView {
  readonly totals: Array<{
    readonly category: MealCategoryValue;
    readonly label: string;
    readonly count: number;
  }>;
  readonly byOption: Array<{
    readonly optionId: string;
    readonly label: string;
    readonly category: MealCategoryValue;
    readonly count: number;
    readonly active: boolean;
  }>;
  readonly dietary: Array<{
    readonly guestId: string;
    readonly guestName: string;
    readonly householdName: string;
    readonly restriction: string;
    readonly mealLabel?: string;
    readonly tableName?: string;
  }>;
  readonly missingSelections: number;
  readonly confirmedAttendees: number;
  readonly attendingWithMeal: number;
  readonly archivedSelectionsCount: number;
  readonly confirmedPlusOnes: number;
  readonly declinedGuests: number;
  readonly pendingGuests: number;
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

function assertWebsiteEdit(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'website.edit')) {
    throw Errors.forbidden('Missing required permission: website.edit.');
  }
  return weddingId;
}

/**
 * Pure server-side catering aggregate computation so unit tests and live API
 * endpoints execute the exact same non-double-counting inclusion rules.
 */
export function computeCateringSummary(params: {
  mealOptions: Array<{
    id: string;
    label: string;
    description: string;
    category: string;
    children_only: boolean;
    active: boolean;
    sort_order: number;
  }>;
  guests: Array<{
    id: string;
    household_id: string;
    first_name: string;
    last_name: string;
    plus_one_of: string | null;
    archived_at: string | null;
    dietary_notes: string | null;
  }>;
  households: Array<{
    id: string;
    name: string;
  }>;
  rsvps: Array<{
    id: string;
    guest_id: string;
    status: string;
    dietary_restrictions: string | null;
    updated_at: string;
  }>;
  mealSelections: Array<{
    rsvp_id: string;
    guest_id: string;
    meal_option_id: string;
  }>;
  seatingAssignments: Array<{
    guest_id: string;
    table_id: string;
  }>;
  seatingTables: Array<{
    id: string;
    name: string;
  }>;
}): { summary: MealSummaryView; selectionCountByOptionId: Map<string, number> } {
  const activeGuests = params.guests.filter((g) => g.archived_at === null);
  const hhNameById = new Map(params.households.map((h) => [h.id, h.name]));
  const mealById = new Map(params.mealOptions.map((m) => [m.id, m]));
  const tableNameById = new Map(params.seatingTables.map((t) => [t.id, t.name]));
  const tableIdByGuest = new Map(params.seatingAssignments.map((s) => [s.guest_id, s.table_id]));
  const mealOptionIdByRsvp = new Map(params.mealSelections.map((ms) => [ms.rsvp_id, ms.meal_option_id]));

  // Deduplicate per guest across multiple events (preferring `attending`, then latest update)
  // so no guest or plus-one is ever double-counted.
  const latestRsvpByGuest = new Map<string, (typeof params.rsvps)[number]>();
  for (const r of params.rsvps) {
    const prev = latestRsvpByGuest.get(r.guest_id);
    if (
      !prev ||
      (prev.status !== 'attending' && r.status === 'attending') ||
      (prev.status === r.status && r.updated_at > prev.updated_at)
    ) {
      latestRsvpByGuest.set(r.guest_id, r);
    }
  }

  const selectionCountByOptionId = new Map<string, number>();
  let confirmedAttendees = 0;
  let attendingWithMeal = 0;
  let archivedSelectionsCount = 0;
  let confirmedPlusOnes = 0;
  let declinedGuests = 0;
  let pendingGuests = 0;
  let missingSelections = 0;

  const dietary: MealSummaryView['dietary'] = [];

  for (const g of activeGuests) {
    const r = latestRsvpByGuest.get(g.id);
    const status = r?.status ?? 'pending';

    if (status === 'attending' && r) {
      confirmedAttendees += 1;
      if (g.plus_one_of !== null) confirmedPlusOnes += 1;

      const selectedMealId = mealOptionIdByRsvp.get(r.id);
      const selectedMeal = selectedMealId ? mealById.get(selectedMealId) : undefined;

      if (selectedMeal) {
        attendingWithMeal += 1;
        selectionCountByOptionId.set(
          selectedMeal.id,
          (selectionCountByOptionId.get(selectedMeal.id) ?? 0) + 1,
        );
        if (!selectedMeal.active) {
          archivedSelectionsCount += 1;
        }
      } else {
        missingSelections += 1;
      }

      const restriction = (r.dietary_restrictions ?? g.dietary_notes ?? '').trim();
      if (restriction.length > 0) {
        const tableId = tableIdByGuest.get(g.id);
        dietary.push({
          guestId: g.id,
          guestName: `${g.first_name} ${g.last_name}`.trim(),
          householdName: hhNameById.get(g.household_id) ?? 'Household',
          restriction,
          ...(selectedMeal ? { mealLabel: selectedMeal.label } : {}),
          ...(tableId && tableNameById.get(tableId) ? { tableName: tableNameById.get(tableId) } : {}),
        });
      }
    } else if (status === 'declined' && g.plus_one_of === null) {
      declinedGuests += 1;
    } else if (g.plus_one_of === null) {
      pendingGuests += 1;
    }
  }

  const sortedOptions = [...params.mealOptions].sort((a, b) => a.sort_order - b.sort_order);

  const categories: MealCategoryValue[] = sortedOptions.some((m) => m.category === 'fish')
    ? ['chicken', 'beef', 'fish', 'vegetarian', 'vegan', 'kids', 'other']
    : ['chicken', 'beef', 'vegetarian', 'vegan', 'kids', 'other'];
  const knownCategories = new Set<string>(categories);

  const categoryCounts = new Map<MealCategoryValue, number>();
  for (const m of sortedOptions) {
    const count = selectionCountByOptionId.get(m.id) ?? 0;
    if (count === 0) continue;
    const cat = (knownCategories.has(m.category) ? m.category : 'other') as MealCategoryValue;
    categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + count);
  }

  const totals = categories.map((category) => ({
    category,
    label: MEAL_CATEGORY_LABELS[category],
    count: categoryCounts.get(category) ?? 0,
  }));

  const byOption = sortedOptions
    .map((m) => ({
      optionId: m.id,
      label: m.label,
      category: m.category as MealCategoryValue,
      active: m.active,
      count: selectionCountByOptionId.get(m.id) ?? 0,
    }))
    .filter((o) => o.active || o.count > 0);

  dietary.sort((a, b) => a.guestName.localeCompare(b.guestName));

  return {
    summary: {
      totals,
      byOption,
      dietary,
      missingSelections,
      confirmedAttendees,
      attendingWithMeal,
      archivedSelectionsCount,
      confirmedPlusOnes,
      declinedGuests,
      pendingGuests,
    },
    selectionCountByOptionId,
  };
}

// =============================================================================
// 1. Meal Option CRUD, Reordering & Safe Deletion (AAL2 + Live RLS + RBAC)
// =============================================================================

export async function listMealOptions(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<MealOptionWithUsageView[]> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const [optionsRes, guestsRes, rsvpsRes, selectionsRes] = await Promise.all([
    client
      .from('meal_options')
      .select('id, label, description, category, children_only, active, sort_order, version, archived_at, created_at')
      .eq('wedding_id', weddingId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    client
      .from('guests')
      .select('id, household_id, first_name, last_name, plus_one_of, archived_at, dietary_notes')
      .eq('wedding_id', weddingId),
    client
      .from('rsvps')
      .select('id, guest_id, status, dietary_restrictions, updated_at')
      .eq('wedding_id', weddingId),
    client
      .from('meal_selections')
      .select('rsvp_id, guest_id, meal_option_id')
      .eq('wedding_id', weddingId),
  ]);

  if (optionsRes.error || guestsRes.error || rsvpsRes.error || selectionsRes.error) {
    throw Errors.forbidden('Unable to load menu options for this wedding.');
  }

  const { selectionCountByOptionId } = computeCateringSummary({
    mealOptions: optionsRes.data ?? [],
    guests: guestsRes.data ?? [],
    households: [],
    rsvps: rsvpsRes.data ?? [],
    mealSelections: selectionsRes.data ?? [],
    seatingAssignments: [],
    seatingTables: [],
  });

  return (optionsRes.data ?? []).map((m) => ({
    id: m.id,
    label: m.label,
    description: m.description,
    category: m.category as MealCategoryValue,
    childrenOnly: m.children_only,
    active: m.active,
    sortOrder: m.sort_order,
    version: (m as unknown as { version?: number }).version ?? 1,
    archivedAt: (m as unknown as { archived_at?: string | null }).archived_at ?? null,
    selections: selectionCountByOptionId.get(m.id) ?? 0,
  }));
}

export async function createMealOption(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: CreateMealOptionInput,
  requestId: string,
  logger: Logger,
): Promise<MealOptionView> {
  const weddingId = assertWebsiteEdit(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('create_meal_option_atomic', {
    p_wedding_id: weddingId,
    p_label: input.label,
    p_description: input.description,
    p_category: input.category,
    p_children_only: input.childrenOnly,
    p_actor_name: principal.fullName,
    p_request_id: requestId,
  });

  if (error || !data) {
    if (error?.code === '23505') {
      throw Errors.validation('Please check the highlighted fields.', {
        label: 'There is already an option with this name.',
      });
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to edit the menu for this wedding.');
    }
    if (error?.code === '23514') {
      throw Errors.validation(error.message || 'Invalid menu option fields.');
    }
    throw Errors.dependencyUnavailable('Unable to create menu option.');
  }

  const created = data as unknown as MealOptionView;
  logger.info('meal.created', {
    weddingId,
    mealOptionId: created.id,
    category: created.category,
    childrenOnly: created.childrenOnly,
  });
  return created;
}

export async function updateMealOption(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  mealOptionId: string,
  input: UpdateMealOptionInput,
  requestId: string,
  logger: Logger,
): Promise<MealOptionView> {
  const weddingId = assertWebsiteEdit(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('update_meal_option_atomic', {
    p_wedding_id: weddingId,
    p_meal_option_id: mealOptionId,
    p_label: input.label ?? undefined,
    p_description: input.description ?? undefined,
    p_category: input.category ?? undefined,
    p_children_only: input.childrenOnly ?? undefined,
    p_active: input.active ?? undefined,
    p_expected_version: input.expectedVersion ?? undefined,
    p_actor_name: principal.fullName,
    p_request_id: requestId,
  });

  if (error || !data) {
    if (error?.code === '23505') {
      throw Errors.validation('Please check the highlighted fields.', {
        label: 'There is already an option with this name.',
      });
    }
    if (error?.code === 'P0002') {
      throw Errors.notFound('This menu option no longer exists.');
    }
    if (error?.code === '40001') {
      throw Errors.conflict('This menu option was modified elsewhere. Refresh and try again.');
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to edit the menu for this wedding.');
    }
    if (error?.code === '23514') {
      throw Errors.validation(error.message || 'Invalid menu option update.');
    }
    throw Errors.dependencyUnavailable('Unable to update menu option.');
  }

  const updated = data as unknown as MealOptionView;
  logger.info('meal.updated', {
    weddingId,
    mealOptionId: updated.id,
    active: updated.active,
    version: updated.version,
  });
  return updated;
}

export async function reorderMealOptions(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: ReorderMealOptionsInput,
  requestId: string,
  logger: Logger,
): Promise<MealOptionView[]> {
  const weddingId = assertWebsiteEdit(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('reorder_meal_options_atomic', {
    p_wedding_id: weddingId,
    p_ordered_ids: input.ids,
    p_actor_name: principal.fullName,
    p_request_id: requestId,
  });

  if (error || !data) {
    if (error?.code === '40001') {
      throw Errors.conflict('The menu changed in the meantime. Please refresh and try again.');
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to reorder the menu for this wedding.');
    }
    if (error?.code === '23514') {
      throw Errors.validation(error.message || 'Invalid menu option ordering.');
    }
    throw Errors.dependencyUnavailable('Unable to reorder menu options.');
  }

  logger.info('meal.reordered', { weddingId, count: input.ids.length });
  return data as unknown as MealOptionView[];
}

export async function deleteMealOption(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  mealOptionId: string,
  reassignTo: 'none' | string | undefined,
  requestId: string,
  logger: Logger,
): Promise<{ deletedId: string; affectedSelections: number; mode: string }> {
  const weddingId = assertWebsiteEdit(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const reassignMode =
    reassignTo === undefined ? null : reassignTo === 'none' ? 'clear' : 'reassign';
  const reassignToId = reassignMode === 'reassign' ? reassignTo : null;

  const { data, error } = await client.rpc('delete_meal_option_atomic', {
    p_wedding_id: weddingId,
    p_meal_option_id: mealOptionId,
    p_reassign_mode: reassignMode ?? undefined,
    p_reassign_to_id: reassignToId ?? undefined,
    p_actor_name: principal.fullName,
    p_request_id: requestId,
  });

  if (error || !data) {
    if (error?.code === 'P0002') {
      throw Errors.notFound('This menu option no longer exists.');
    }
    if (error?.code === '40001') {
      throw Errors.conflict(
        error.message ||
          'Guests have chosen this option. Deactivate it instead, or move those guests to another option first.',
      );
    }
    if (error?.code === '42501') {
      throw Errors.forbidden('You do not have permission to delete this menu option.');
    }
    if (error?.code === '23514') {
      throw Errors.validation(error.message || 'Choose a valid replacement menu option.', {
        reassignTo: error.message || 'Choose a valid option.',
      });
    }
    throw Errors.dependencyUnavailable('Unable to delete menu option.');
  }

  const deleted = data as unknown as { deletedId: string; affectedSelections: number; mode: string };
  logger.info('meal.deleted', {
    weddingId,
    deletedMealOptionId: deleted.deletedId,
    affectedSelections: deleted.affectedSelections,
    mode: deleted.mode,
  });
  return deleted;
}

// =============================================================================
// 2. Authoritative Catering Summary (AAL2 + Live RLS)
// =============================================================================

export async function getMealSummary(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<MealSummaryView> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const [optionsRes, guestsRes, householdsRes, rsvpsRes, selectionsRes, seatsRes, tablesRes] =
    await Promise.all([
      client
        .from('meal_options')
        .select('id, label, description, category, children_only, active, sort_order')
        .eq('wedding_id', weddingId)
        .order('sort_order', { ascending: true }),
      client
        .from('guests')
        .select('id, household_id, first_name, last_name, plus_one_of, archived_at, dietary_notes')
        .eq('wedding_id', weddingId),
      client.from('households').select('id, name').eq('wedding_id', weddingId),
      client
        .from('rsvps')
        .select('id, guest_id, status, dietary_restrictions, updated_at')
        .eq('wedding_id', weddingId),
      client
        .from('meal_selections')
        .select('rsvp_id, guest_id, meal_option_id')
        .eq('wedding_id', weddingId),
      client.from('seating_assignments').select('guest_id, table_id').eq('wedding_id', weddingId),
      client
        .from('seating_tables')
        .select('id, name')
        .eq('wedding_id', weddingId)
        .is('archived_at', null),
    ]);

  if (optionsRes.error || guestsRes.error || householdsRes.error || rsvpsRes.error) {
    throw Errors.forbidden('Unable to load catering summary for this wedding.');
  }

  const { summary } = computeCateringSummary({
    mealOptions: optionsRes.data ?? [],
    guests: guestsRes.data ?? [],
    households: householdsRes.data ?? [],
    rsvps: rsvpsRes.data ?? [],
    mealSelections: selectionsRes.data ?? [],
    seatingAssignments: seatsRes.data ?? [],
    seatingTables: tablesRes.data ?? [],
  });

  return summary;
}
