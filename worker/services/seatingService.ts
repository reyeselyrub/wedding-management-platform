import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { WorkerConfig } from '../config/env';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type { MealCategoryValue } from '../schemas/meals';
import type {
  AssignGuestSeatInput,
  BulkAssignSeatingInput,
  CreateSeatingTableInput,
  TableShapeValue,
  UpdateSeatingTableInput,
} from '../schemas/seating';

/**
 * Phase 6B Real Interactive Seating Management, Capacity Enforcement &
 * Table-Level Catering Service.
 *
 * Security & Integrity Invariants:
 * - Strictly executes through the caller's request-scoped AAL2 RLS Supabase
 *   client (`authenticated`). ZERO `service_role` bypass.
 * - Seating mutations require `seating.manage` (`owner`, `partner`, `planner`,
 *   `coordinator`); read-only `viewer` has SELECT-only access.
 * - Authoritative capacity, confirmed-attendance eligibility, and atomic
 *   transfers are enforced inside PostgreSQL RPCs & triggers with deterministic
 *   `ORDER BY id ASC FOR UPDATE` row locking.
 * - Dietary privacy: free-text dietary/allergy restrictions in seating
 *   responses are ONLY returned to AAL2 actors holding `rsvps.manage`.
 *   Read-only viewers receive aggregate `dietaryCount` only, and contact PII
 *   (email, phone, private guest notes) is NEVER exposed in seating payloads.
 */

export const SEATING_CATERING_DISCLAIMER =
  'Guest-reported requirements for catering planning. Confirm ingredients, allergens, and cross-contact controls directly with your caterer.';

export interface SeatingTableView {
  readonly id: string;
  readonly name: string;
  readonly capacity: number;
  readonly shape: TableShapeValue;
  readonly notes?: string;
  readonly eventId?: string | null;
  readonly sortOrder: number;
  readonly version: number;
  readonly occupancy?: number;
  readonly remaining?: number;
  readonly isFull?: boolean;
}

export interface SeatAssignmentView {
  readonly guestId: string;
  readonly tableId: string;
  readonly seatNumber?: number | null;
  readonly assignedAt?: string;
}

export interface TableCateringSummaryView {
  readonly tableId: string;
  readonly tableName: string;
  readonly capacity: number;
  readonly occupiedSeats: number;
  readonly remainingSeats: number;
  readonly isFull: boolean;
  readonly byOption: Array<{
    readonly optionId: string;
    readonly label: string;
    readonly category: MealCategoryValue;
    readonly active: boolean;
    readonly count: number;
  }>;
  readonly missingSelections: number;
  readonly archivedSelectionsCount: number;
  readonly dietaryCount: number;
  readonly dietaryRedacted: boolean;
  readonly dietary: Array<{
    readonly guestId: string;
    readonly guestName: string;
    readonly restriction: string;
    readonly mealLabel?: string;
  }>;
  readonly cateringNotice: string;
}

export interface SeatingStatisticsView {
  readonly confirmedAttendees: number;
  readonly seatedAttendees: number;
  readonly unassignedAttendees: number;
  readonly confirmedPlusOnes: number;
  readonly seatedPlusOnes: number;
  readonly tableCount: number;
  readonly totalCapacity: number;
  readonly occupiedSeats: number;
  readonly remainingSeats: number;
  readonly fullTablesCount: number;
  readonly overCapacityTablesCount: number;
  readonly eventId: string | null;
  readonly eventTitle: string | null;
}

export interface SeatingEligibleGuestView {
  readonly guestId: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly householdId: string;
  readonly householdName: string;
  readonly isPlusOne: boolean;
  readonly ageGroup: 'adult' | 'child';
  readonly tableId: string | null;
  readonly tableName: string | null;
  readonly seatNumber: number | null;
  readonly mealOptionId: string | null;
  readonly mealLabel: string | null;
  readonly mealActive: boolean | null;
  readonly hasDietaryNote: boolean;
  readonly dietary?: string;
}

export interface SeatingAuditEventView {
  readonly id: string;
  readonly type: string;
  readonly at: string;
  readonly actor: {
    readonly kind: 'guest' | 'user' | 'system';
    readonly id?: string;
    readonly name: string;
  };
  readonly householdId?: string;
  readonly summary: string;
}

export interface SeatingPlanView {
  readonly tables: SeatingTableView[];
  readonly assignments: SeatAssignmentView[];
  readonly statistics: SeatingStatisticsView;
  readonly tableCatering: TableCateringSummaryView[];
  readonly eligibleGuests: SeatingEligibleGuestView[];
  readonly unassignedGuests: SeatingEligibleGuestView[];
  readonly history: SeatingAuditEventView[];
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

function assertSeatingManage(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'seating.manage')) {
    throw Errors.forbidden('Missing required permission: seating.manage.');
  }
  return weddingId;
}

function mapPgError(error: { code?: string; message?: string }): never {
  const code = error.code ?? '';
  const msg = error.message ?? '';

  if (code === '42501') {
    throw Errors.forbidden('You do not have permission to manage seating for this wedding.');
  }
  if (code === 'P0002') {
    throw Errors.notFound(msg || 'The requested seating resource was not found.');
  }
  if (code === '23505') {
    if (msg.toLowerCase().includes('seating_tables_wedding_name_uidx')) {
      throw Errors.conflict('A table with that name already exists.', {
        name: 'A table with that name already exists.',
      });
    }
    if (msg.toLowerCase().includes('seat_number') || msg.toLowerCase().includes('wedding_table_seat')) {
      throw Errors.conflict('That seat number is already taken at this table.', {
        seatNumber: 'Seat number is already occupied.',
      });
    }
    throw Errors.conflict('A duplicate seating record already exists.');
  }
  if (code === '40001') {
    throw Errors.conflict(
      msg || 'Seating conflict detected (table full or modified concurrently). Refresh and try again.',
    );
  }
  if (code === '23514' || code === '22P02' || code === '23503') {
    throw Errors.validation(msg || 'Invalid seating operation.');
  }
  throw Errors.internal('Unable to complete seating operation.');
}

/**
 * Pure server-side seating & table-catering computation so unit tests and
 * live API endpoints execute the exact same attendance, deduplication,
 * capacity, and dietary-privacy rules.
 */
export function computeSeatingPlan(params: {
  tables: Array<{
    id: string;
    name: string;
    capacity: number;
    shape: string;
    notes: string | null;
    event_id: string | null;
    sort_order: number;
    version: number;
    archived_at: string | null;
    created_at?: string;
  }>;
  assignments: Array<{
    guest_id: string;
    table_id: string;
    seat_number: number | null;
    assigned_at: string;
  }>;
  guests: Array<{
    id: string;
    household_id: string;
    first_name: string;
    last_name: string;
    age_group: string;
    plus_one_of: string | null;
    archived_at: string | null;
    dietary_notes: string | null;
  }>;
  households: Array<{
    id: string;
    name: string;
  }>;
  events: Array<{
    id: string;
    kind: string;
    title: string;
    sort_order: number;
  }>;
  rsvps: Array<{
    id: string;
    guest_id: string;
    event_id: string;
    status: string;
    dietary_restrictions: string | null;
    updated_at: string;
  }>;
  mealOptions: Array<{
    id: string;
    label: string;
    category: string;
    active: boolean;
    sort_order: number;
  }>;
  mealSelections: Array<{
    rsvp_id: string;
    guest_id: string;
    meal_option_id: string;
  }>;
  includeDietaryDetails: boolean;
  history?: SeatingAuditEventView[];
}): SeatingPlanView {
  const activeTablesRaw = params.tables
    .filter((t) => t.archived_at === null)
    .sort((a, b) => {
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      return (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id);
    });

  const activeTableById = new Map(activeTablesRaw.map((t) => [t.id, t]));
  const hhNameById = new Map(params.households.map((h) => [h.id, h.name]));
  const mealById = new Map(params.mealOptions.map((m) => [m.id, m]));
  const mealOptionIdByRsvp = new Map(params.mealSelections.map((ms) => [ms.rsvp_id, ms.meal_option_id]));

  const sortedEvents = [...params.events].sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));
  const receptionEvents = sortedEvents.filter((e) => e.kind === 'reception');
  const primaryReceptionEvent = receptionEvents[0] ?? null;
  const receptionEventIds = new Set(receptionEvents.map((e) => e.id));

  // Resolve the authoritative reception RSVP per guest (strictly excluding ceremony-only
  // RSVPs when a reception event exists, and deduplicating per guest).
  const eligibleRsvpByGuest = new Map<string, (typeof params.rsvps)[number]>();
  for (const r of params.rsvps) {
    if (r.status !== 'attending') continue;
    if (receptionEventIds.size > 0 && !receptionEventIds.has(r.event_id)) continue;

    const prev = eligibleRsvpByGuest.get(r.guest_id);
    if (!prev || r.updated_at > prev.updated_at) {
      eligibleRsvpByGuest.set(r.guest_id, r);
    }
  }

  // Fallback meal lookup if meal selection was attached to another attending RSVP for the same guest
  const fallbackMealByGuest = new Map<string, string>();
  for (const ms of params.mealSelections) {
    if (!fallbackMealByGuest.has(ms.guest_id)) {
      fallbackMealByGuest.set(ms.guest_id, ms.meal_option_id);
    }
  }

  const activeGuests = params.guests.filter((g) => g.archived_at === null);
  const eligibleGuestMap = new Map<string, (typeof activeGuests)[number]>();
  for (const g of activeGuests) {
    if (eligibleRsvpByGuest.has(g.id)) {
      eligibleGuestMap.set(g.id, g);
    }
  }

  // Only count active assignments pointing to active tables and eligible non-archived guests.
  const validAssignments: SeatAssignmentView[] = [];
  const assignmentByGuest = new Map<string, SeatAssignmentView>();
  const guestsByTableId = new Map<string, SeatingEligibleGuestView[]>();

  for (const sa of params.assignments) {
    if (!activeTableById.has(sa.table_id)) continue;
    if (!eligibleGuestMap.has(sa.guest_id)) continue;
    if (assignmentByGuest.has(sa.guest_id)) continue;

    const view: SeatAssignmentView = {
      guestId: sa.guest_id,
      tableId: sa.table_id,
      ...(sa.seat_number !== null ? { seatNumber: sa.seat_number } : {}),
      assignedAt: sa.assigned_at,
    };
    validAssignments.push(view);
    assignmentByGuest.set(sa.guest_id, view);
  }

  const eligibleGuests: SeatingEligibleGuestView[] = [];
  let confirmedPlusOnes = 0;
  let seatedPlusOnes = 0;

  for (const g of activeGuests) {
    const rsvp = eligibleRsvpByGuest.get(g.id);
    if (!rsvp) continue;

    const isPlusOne = g.plus_one_of !== null;
    if (isPlusOne) confirmedPlusOnes += 1;

    const seat = assignmentByGuest.get(g.id) ?? null;
    const assignedTable = seat ? activeTableById.get(seat.tableId) ?? null : null;
    if (isPlusOne && assignedTable) seatedPlusOnes += 1;

    const mealOptionId = mealOptionIdByRsvp.get(rsvp.id) ?? fallbackMealByGuest.get(g.id) ?? null;
    const mealOption = mealOptionId ? mealById.get(mealOptionId) ?? null : null;
    const rawDietary = (rsvp.dietary_restrictions ?? g.dietary_notes ?? '').trim();
    const hasDietaryNote = rawDietary.length > 0;

    const guestView: SeatingEligibleGuestView = {
      guestId: g.id,
      firstName: g.first_name,
      lastName: g.last_name,
      householdId: g.household_id,
      householdName: hhNameById.get(g.household_id) ?? 'Household',
      isPlusOne,
      ageGroup: g.age_group === 'child' ? 'child' : 'adult',
      tableId: assignedTable?.id ?? null,
      tableName: assignedTable?.name ?? null,
      seatNumber: seat?.seatNumber ?? null,
      mealOptionId: mealOption?.id ?? null,
      mealLabel: mealOption?.label ?? null,
      mealActive: mealOption ? mealOption.active : null,
      hasDietaryNote,
      ...(params.includeDietaryDetails && hasDietaryNote ? { dietary: rawDietary } : {}),
    };

    eligibleGuests.push(guestView);
    if (assignedTable) {
      const list = guestsByTableId.get(assignedTable.id) ?? [];
      list.push(guestView);
      guestsByTableId.set(assignedTable.id, list);
    }
  }

  eligibleGuests.sort(
    (a, b) =>
      a.householdName.localeCompare(b.householdName) ||
      a.firstName.localeCompare(b.firstName) ||
      a.lastName.localeCompare(b.lastName),
  );

  const unassignedGuests = eligibleGuests.filter((g) => g.tableId === null);

  let totalCapacity = 0;
  let occupiedSeats = 0;
  let fullTablesCount = 0;
  let overCapacityTablesCount = 0;

  const tables: SeatingTableView[] = [];
  const tableCatering: TableCateringSummaryView[] = [];

  for (const t of activeTablesRaw) {
    const seatedList = guestsByTableId.get(t.id) ?? [];
    const occupied = seatedList.length;
    const remaining = Math.max(0, t.capacity - occupied);
    const isFull = occupied >= t.capacity;

    totalCapacity += t.capacity;
    occupiedSeats += occupied;
    if (isFull) fullTablesCount += 1;
    if (occupied > t.capacity) overCapacityTablesCount += 1;

    tables.push({
      id: t.id,
      name: t.name,
      capacity: t.capacity,
      shape: t.shape === 'long' ? 'long' : 'round',
      ...(t.notes ? { notes: t.notes } : {}),
      eventId: t.event_id,
      sortOrder: t.sort_order,
      version: t.version,
      occupancy: occupied,
      remaining,
      isFull,
    });

    const optionCounts = new Map<string, number>();
    let missingSelections = 0;
    let archivedSelectionsCount = 0;
    let dietaryCount = 0;
    const dietaryEntries: TableCateringSummaryView['dietary'] = [];

    for (const sg of seatedList) {
      if (sg.mealOptionId && mealById.has(sg.mealOptionId)) {
        optionCounts.set(sg.mealOptionId, (optionCounts.get(sg.mealOptionId) ?? 0) + 1);
        if (sg.mealActive === false) {
          archivedSelectionsCount += 1;
        }
      } else {
        missingSelections += 1;
      }

      if (sg.hasDietaryNote) {
        dietaryCount += 1;
        if (params.includeDietaryDetails && sg.dietary) {
          dietaryEntries.push({
            guestId: sg.guestId,
            guestName: `${sg.firstName} ${sg.lastName}`.trim(),
            restriction: sg.dietary,
            ...(sg.mealLabel ? { mealLabel: sg.mealLabel } : {}),
          });
        }
      }
    }

    const byOption = [...params.mealOptions]
      .sort((a, b) => a.sort_order - b.sort_order)
      .filter((m) => (optionCounts.get(m.id) ?? 0) > 0)
      .map((m) => ({
        optionId: m.id,
        label: m.label,
        category: m.category as MealCategoryValue,
        active: m.active,
        count: optionCounts.get(m.id) ?? 0,
      }));

    dietaryEntries.sort((a, b) => a.guestName.localeCompare(b.guestName));

    tableCatering.push({
      tableId: t.id,
      tableName: t.name,
      capacity: t.capacity,
      occupiedSeats: occupied,
      remainingSeats: remaining,
      isFull,
      byOption,
      missingSelections,
      archivedSelectionsCount,
      dietaryCount,
      dietaryRedacted: !params.includeDietaryDetails && dietaryCount > 0,
      dietary: dietaryEntries,
      cateringNotice: SEATING_CATERING_DISCLAIMER,
    });
  }

  const statistics: SeatingStatisticsView = {
    confirmedAttendees: eligibleGuests.length,
    seatedAttendees: occupiedSeats,
    unassignedAttendees: Math.max(0, eligibleGuests.length - occupiedSeats),
    confirmedPlusOnes,
    seatedPlusOnes,
    tableCount: tables.length,
    totalCapacity,
    occupiedSeats,
    remainingSeats: Math.max(0, totalCapacity - occupiedSeats),
    fullTablesCount,
    overCapacityTablesCount,
    eventId: primaryReceptionEvent?.id ?? null,
    eventTitle: primaryReceptionEvent?.title ?? null,
  };

  return {
    tables,
    assignments: validAssignments,
    statistics,
    tableCatering,
    eligibleGuests,
    unassignedGuests,
    history: params.history ?? [],
  };
}

export async function getSeatingPlan(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<SeatingPlanView> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);
  const includeDietaryDetails = roleHasPermission(principal.role, 'rsvps.manage');

  const [tablesRes, seatsRes, guestsRes, householdsRes, eventsRes, rsvpsRes, mealOptRes, mealSelRes, auditRes] =
    await Promise.all([
      client
        .from('seating_tables')
        .select('id, name, capacity, shape, notes, event_id, sort_order, version, archived_at, created_at')
        .eq('wedding_id', weddingId)
        .is('archived_at', null)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true }),
      client
        .from('seating_assignments')
        .select('guest_id, table_id, seat_number, assigned_at')
        .eq('wedding_id', weddingId),
      client
        .from('guests')
        .select('id, household_id, first_name, last_name, age_group, plus_one_of, archived_at, dietary_notes')
        .eq('wedding_id', weddingId)
        .is('archived_at', null),
      client.from('households').select('id, name').eq('wedding_id', weddingId),
      client.from('events').select('id, kind, title, sort_order').eq('wedding_id', weddingId),
      client
        .from('rsvps')
        .select('id, guest_id, event_id, status, dietary_restrictions, updated_at')
        .eq('wedding_id', weddingId),
      client
        .from('meal_options')
        .select('id, label, category, active, sort_order')
        .eq('wedding_id', weddingId),
      client
        .from('meal_selections')
        .select('rsvp_id, guest_id, meal_option_id')
        .eq('wedding_id', weddingId),
      client
        .from('audit_logs')
        .select('id, event_type, occurred_at, actor_kind, actor_id, actor_name, household_id, summary')
        .eq('wedding_id', weddingId)
        .like('event_type', 'seating.%')
        .order('occurred_at', { ascending: false })
        .limit(25),
    ]);

  if (tablesRes.error || seatsRes.error || guestsRes.error || householdsRes.error || rsvpsRes.error) {
    throw Errors.forbidden('Unable to load seating plan for this wedding.');
  }

  const history: SeatingAuditEventView[] = (auditRes.data ?? []).map((e) => ({
    id: e.id,
    type: e.event_type,
    at: e.occurred_at,
    actor: {
      kind: e.actor_kind as 'guest' | 'user' | 'system',
      ...(e.actor_id ? { id: e.actor_id } : {}),
      name: e.actor_name,
    },
    ...(e.household_id ? { householdId: e.household_id } : {}),
    summary: e.summary,
  }));

  return computeSeatingPlan({
    tables: tablesRes.data ?? [],
    assignments: seatsRes.data ?? [],
    guests: guestsRes.data ?? [],
    households: householdsRes.data ?? [],
    events: eventsRes.data ?? [],
    rsvps: rsvpsRes.data ?? [],
    mealOptions: mealOptRes.data ?? [],
    mealSelections: mealSelRes.data ?? [],
    includeDietaryDetails,
    history,
  });
}

export async function listSeatingTables(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<SeatingTableView[]> {
  const plan = await getSeatingPlan(config, principal);
  return plan.tables;
}

export async function listSeatingAssignments(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<SeatAssignmentView[]> {
  const plan = await getSeatingPlan(config, principal);
  return plan.assignments;
}

export async function getTableCateringSummary(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  tableId: string,
): Promise<TableCateringSummaryView> {
  const plan = await getSeatingPlan(config, principal);
  const found = plan.tableCatering.find((t) => t.tableId === tableId);
  if (!found) {
    throw Errors.notFound('Seating table not found.');
  }
  return found;
}

export async function getSeatingHistory(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
): Promise<SeatingAuditEventView[]> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client
    .from('audit_logs')
    .select('id, event_type, occurred_at, actor_kind, actor_id, actor_name, household_id, summary')
    .eq('wedding_id', weddingId)
    .like('event_type', 'seating.%')
    .order('occurred_at', { ascending: false })
    .limit(50);

  if (error) {
    throw Errors.forbidden('Unable to load seating history for this wedding.');
  }

  return (data ?? []).map((e) => ({
    id: e.id,
    type: e.event_type,
    at: e.occurred_at,
    actor: {
      kind: e.actor_kind as 'guest' | 'user' | 'system',
      ...(e.actor_id ? { id: e.actor_id } : {}),
      name: e.actor_name,
    },
    ...(e.household_id ? { householdId: e.household_id } : {}),
    summary: e.summary,
  }));
}

export async function createSeatingTable(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: CreateSeatingTableInput,
  requestId: string,
  logger: Logger,
): Promise<SeatingTableView> {
  const weddingId = assertSeatingManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('create_seating_table_atomic', {
    p_wedding_id: weddingId,
    p_name: input.name,
    p_capacity: input.capacity,
    p_shape: input.shape,
    p_notes: input.notes ?? undefined,
    p_event_id: input.eventId ?? undefined,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Failed to create seating table.' });
  }

  const row = data as Record<string, unknown>;
  logger.info('seating.table_created', {
    weddingId,
    tableId: String(row.id ?? ''),
    capacity: Number(row.capacity ?? 0),
  });

  return {
    id: String(row.id),
    name: String(row.name),
    capacity: Number(row.capacity),
    shape: row.shape === 'long' ? 'long' : 'round',
    ...(typeof row.notes === 'string' && row.notes.length > 0 ? { notes: row.notes } : {}),
    eventId: (row.eventId as string | null) ?? null,
    sortOrder: Number(row.sortOrder ?? 0),
    version: Number(row.version ?? 1),
    occupancy: 0,
    remaining: Number(row.capacity),
    isFull: false,
  };
}

export async function updateSeatingTable(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  tableId: string,
  input: UpdateSeatingTableInput,
  requestId: string,
  logger: Logger,
): Promise<SeatingTableView> {
  const weddingId = assertSeatingManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('update_seating_table_atomic', {
    p_wedding_id: weddingId,
    p_table_id: tableId,
    p_name: input.name ?? undefined,
    p_capacity: input.capacity ?? undefined,
    p_shape: input.shape ?? undefined,
    p_notes: input.notes === null ? undefined : (input.notes ?? undefined),
    p_clear_notes: input.notes === null,
    p_sort_order: input.sortOrder ?? undefined,
    p_expected_version: input.expectedVersion ?? undefined,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Failed to update seating table.' });
  }

  const row = data as Record<string, unknown>;
  logger.info('seating.table_updated', {
    weddingId,
    tableId,
    version: Number(row.version ?? 1),
  });

  return {
    id: String(row.id),
    name: String(row.name),
    capacity: Number(row.capacity),
    shape: row.shape === 'long' ? 'long' : 'round',
    ...(typeof row.notes === 'string' && row.notes.length > 0 ? { notes: row.notes } : {}),
    eventId: (row.eventId as string | null) ?? null,
    sortOrder: Number(row.sortOrder ?? 0),
    version: Number(row.version ?? 1),
  };
}

export async function deleteSeatingTable(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  tableId: string,
  expectedVersion: number | undefined,
  requestId: string,
  logger: Logger,
): Promise<{ tableId: string; tableName: string; unassignedCount: number; unassignedGuestIds: string[] }> {
  const weddingId = assertSeatingManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('delete_seating_table_atomic', {
    p_wedding_id: weddingId,
    p_table_id: tableId,
    p_expected_version: expectedVersion ?? undefined,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Failed to delete seating table.' });
  }

  const row = data as Record<string, unknown>;
  const result = {
    tableId: String(row.tableId ?? tableId),
    tableName: String(row.tableName ?? ''),
    unassignedCount: Number(row.unassignedCount ?? 0),
    unassignedGuestIds: Array.isArray(row.unassignedGuestIds)
      ? row.unassignedGuestIds.map((x) => String(x))
      : [],
  };

  logger.info('seating.table_deleted', {
    weddingId,
    tableId: result.tableId,
    unassignedCount: result.unassignedCount,
  });

  return result;
}

export async function assignGuestSeat(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  guestId: string,
  input: AssignGuestSeatInput,
  requestId: string,
  logger: Logger,
): Promise<SeatAssignmentView[]> {
  const weddingId = assertSeatingManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('assign_guest_seat_atomic', {
    p_wedding_id: weddingId,
    p_guest_id: guestId,
    p_table_id: input.tableId ?? undefined,
    p_seat_number: input.seatNumber ?? undefined,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Failed to update guest seating assignment.' });
  }

  const row = data as Record<string, unknown>;
  logger.info('seating.assignment_changed', {
    weddingId,
    action: String(row.action ?? 'assigned'),
    guestId,
    tableId: input.tableId,
  });

  return listSeatingAssignments(config, principal);
}

export async function bulkAssignSeating(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  input: BulkAssignSeatingInput,
  requestId: string,
  logger: Logger,
): Promise<{
  tableId: string;
  assignedCount: number;
  guestIds: string[];
  assignments: SeatAssignmentView[];
}> {
  const weddingId = assertSeatingManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('bulk_assign_seating_atomic', {
    p_wedding_id: weddingId,
    p_guest_ids: input.guestIds,
    p_table_id: input.tableId,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Failed to assign guests to table.' });
  }

  const row = data as Record<string, unknown>;
  logger.info('seating.bulk_assigned', {
    weddingId,
    tableId: input.tableId,
    assignedCount: Number(row.assignedCount ?? input.guestIds.length),
  });

  const assignments = await listSeatingAssignments(config, principal);

  return {
    tableId: String(row.tableId ?? input.tableId),
    assignedCount: Number(row.assignedCount ?? input.guestIds.length),
    guestIds: Array.isArray(row.guestIds) ? row.guestIds.map((x) => String(x)) : input.guestIds,
    assignments,
  };
}
