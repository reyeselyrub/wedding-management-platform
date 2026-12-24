/**
 * Read-model derivations over the mock database.
 * Phase 2: these become SQL views / API aggregations computed server-side.
 */
import type { DashboardStats, GuestRow, GuestRsvpStatus, Invitation, InvitationContext, MealSummary, MealCategory, RSVP } from '@/types';
import { isMealActive, MEAL_CATEGORY_LABELS } from '@/domain/meals';
import { clock } from '@/utils/clock';
import type { MockDatabase } from './schema';


export const mealCategoryLabel = (c: MealCategory) => MEAL_CATEGORY_LABELS[c];

export function rsvpForHousehold(db: MockDatabase, householdId: string): RSVP | undefined {
  return db.rsvps.find((r) => r.householdId === householdId);
}

export function guestRsvpStatus(db: MockDatabase, guestId: string, householdId: string): GuestRsvpStatus {
  const rsvp = rsvpForHousehold(db, householdId);
  if (!rsvp) return 'pending';
  const response = rsvp.responses.find((r) => r.guestId === guestId);
  if (response) return response.attending ? 'attending' : 'declined';
  if (rsvp.plusOne?.guestId === guestId) return 'attending';
  return 'pending';
}

export function buildGuestRows(db: MockDatabase, includeArchived = false): GuestRow[] {
  const mealById = new Map(db.wedding.meals.map((m) => [m.id, m]));
  return db.guests
    .filter((g) => includeArchived || !g.archived)
    .map((guest) => {
      const household = db.households.find((h) => h.id === guest.householdId)!;
      const invitation = primaryInvitation(db, household.id)!;
      const rsvp = rsvpForHousehold(db, household.id);
      const response = rsvp?.responses.find((r) => r.guestId === guest.id);
      const plus = rsvp?.plusOne?.guestId === guest.id ? rsvp.plusOne : undefined;
      const mealId = response?.mealOptionId ?? plus?.mealOptionId;
      const meal = mealId ? mealById.get(mealId) : undefined;
      const seat = db.seats.find((s) => s.guestId === guest.id);
      const table = seat ? db.tables.find((t) => t.id === seat.tableId) : undefined;
      return {
        guest,
        household,
        invitation,
        rsvpStatus: guestRsvpStatus(db, guest.id, household.id),
        mealOptionId: meal?.id,
        mealLabel: meal?.label,
        mealCategory: meal?.category,
        dietary: response?.dietaryRestrictions ?? plus?.dietaryRestrictions ?? guest.dietaryNotes,
        tableId: table?.id,
        tableName: table?.name,
        householdSeatsConfirmed: rsvp ? rsvp.responses.filter((r) => r.attending).length + (rsvp.plusOne ? 1 : 0) : 0,
      };
    });
}

/** The live invitation for a household (ignores demo error-state tokens). */
export function primaryInvitation(db: MockDatabase, householdId: string): Invitation | undefined {
  return db.invitations.find((i) => i.householdId === householdId && !i.id.startsWith('inv-demo-'));
}

export function computeStats(db: MockDatabase): DashboardStats {
  const rows = buildGuestRows(db);
  const invitedRows = rows.filter((r) => !r.guest.plusOneOf);
  const activeHouseholds = db.households.filter((h) => db.guests.some((g) => g.householdId === h.id && !g.archived));
  const responded = activeHouseholds.filter((h) => rsvpForHousehold(db, h.id));
  const attending = rows.filter((r) => r.rsvpStatus === 'attending');
  return {
    invited: invitedRows.length,
    householdsInvited: activeHouseholds.length,
    householdsResponded: responded.length,
    confirmedHouseholds: responded.filter((h) => rsvpForHousehold(db, h.id)!.responses.some((r) => r.attending)).length,
    attending: attending.length,
    declined: invitedRows.filter((r) => r.rsvpStatus === 'declined').length,
    pending: invitedRows.filter((r) => r.rsvpStatus === 'pending').length,
    plusOnes: rows.filter((r) => r.guest.plusOneOf).length,
    mealsSelected: attending.filter((r) => r.mealLabel).length,
    dietaryRestrictions: attending.filter((r) => r.dietary).length,
    responseRate: activeHouseholds.length ? responded.length / activeHouseholds.length : 0,
  };
}

export function computeMealSummary(db: MockDatabase): MealSummary {
  const rows = buildGuestRows(db).filter((r) => r.rsvpStatus === 'attending');
  // Fish only gets its own total once the menu actually offers a fish option.
  const categories: MealCategory[] = db.wedding.meals.some((m) => m.category === 'fish')
    ? ['chicken', 'beef', 'fish', 'vegetarian', 'vegan', 'kids', 'other']
    : ['chicken', 'beef', 'vegetarian', 'vegan', 'kids', 'other'];
  const knownCategories = new Set(categories);
  return {
    totals: categories.map((category) => ({
      category,
      label: mealCategoryLabel(category),
      count: rows.filter((r) => (r.mealCategory && knownCategories.has(r.mealCategory) ? r.mealCategory : r.mealCategory ? 'other' : null) === category).length,
    })),
    // Counted by option id (not label), so renaming an option never loses its
    // count. Deactivated options stay listed while guests still have them.
    byOption: db.wedding.meals
      .map((m) => ({
        optionId: m.id,
        label: m.label,
        category: m.category,
        active: isMealActive(m),
        count: rows.filter((r) => r.mealOptionId === m.id).length,
      }))
      .filter((o) => o.active || o.count > 0),
    dietary: rows
      .filter((r) => r.dietary)
      .map((r) => ({
        guestName: `${r.guest.firstName} ${r.guest.lastName}`,
        householdName: r.household.name,
        restriction: r.dietary!,
        mealLabel: r.mealLabel,
        tableName: r.tableName,
      })),
    missingSelections: rows.filter((r) => !r.mealLabel).length,
  };
}

/** Pending households whose invitation was opened/sent > 14 days ago, or failed delivery. */
export function needsFollowUp(db: MockDatabase, inv: Invitation): boolean {
  if (rsvpForHousehold(db, inv.householdId)) return false;
  if (inv.status === 'delivery_failed') return true;
  const since = inv.sentAt ? clock.now() - new Date(inv.sentAt).getTime() : 0;
  return (inv.status === 'sent' || inv.status === 'opened') && since > 14 * 86_400_000;
}

export function buildInvitationContext(db: MockDatabase, inv: Invitation): InvitationContext {
  const household = db.households.find((h) => h.id === inv.householdId)!;
  const rsvp = rsvpForHousehold(db, household.id) ?? null;
  const now = clock.now();
  const deadline = new Date(db.wedding.rsvp.deadline).getTime();
  const editableUntil = new Date(db.wedding.rsvp.editableUntil).getTime();
  return {
    invitationId: inv.id,
    household: { id: household.id, salutation: household.salutation, seatsAllocated: household.seatsAllocated, plusOneAllowed: household.plusOneAllowed },
    members: db.guests
      .filter((g) => g.householdId === household.id && !g.archived && !g.plusOneOf)
      .map((g) => ({ guestId: g.id, firstName: g.firstName, lastName: g.lastName, ageGroup: g.ageGroup })),
    rsvp: rsvp ? structuredClone(rsvp) : null,
    rsvpOpen: now <= deadline,
    canEdit: now <= editableUntil,
  };
}
