import { describe, expect, it } from 'vitest';
import {
  assignGuestSeatSchema,
  bulkAssignSeatingSchema,
  createSeatingTableSchema,
  updateSeatingTableSchema,
} from '../../schemas/seating';
import { computeSeatingPlan } from '../../services/seatingService';

const TABLE_1 = '11111111-1111-4111-8111-111111111101';
const TABLE_2 = '11111111-1111-4111-8111-111111111102';
const TABLE_ARCHIVED = '11111111-1111-4111-8111-111111111103';
const EV_CEREMONY = '22222222-2222-4222-8222-222222222201';
const EV_RECEPTION = '22222222-2222-4222-8222-222222222202';
const HH_1 = '33333333-3333-4333-8333-333333333301';
const HH_2 = '33333333-3333-4333-8333-333333333302';
const G_1 = '44444444-4444-4444-8444-444444444401';
const G_2 = '44444444-4444-4444-8444-444444444402';
const G_PLUS = '44444444-4444-4444-8444-444444444403';
const G_DECLINED = '44444444-4444-4444-8444-444444444404';
const G_PENDING = '44444444-4444-4444-8444-444444444405';
const G_CEREMONY_ONLY = '44444444-4444-4444-8444-444444444406';
const G_ARCHIVED = '44444444-4444-4444-8444-444444444407';
const M_FISH = '55555555-5555-4555-8555-555555555501';
const M_RETIRED = '55555555-5555-4555-8555-555555555502';

describe('Phase 6B Seating Validation Schemas & Pure Plan Computation (unit)', () => {
  it('validates createSeatingTableSchema bounds, shapes, control chars, and strict fields', () => {
    expect(
      createSeatingTableSchema.safeParse({
        name: 'Table 1 · Olive Grove',
        capacity: 8,
        shape: 'round',
        notes: 'Near the terrace',
      }).success,
    ).toBe(true);

    expect(createSeatingTableSchema.safeParse({ name: '', capacity: 8, shape: 'round' }).success).toBe(false);
    expect(createSeatingTableSchema.safeParse({ name: 'T1', capacity: 0, shape: 'round' }).success).toBe(false);
    expect(createSeatingTableSchema.safeParse({ name: 'T1', capacity: 31, shape: 'round' }).success).toBe(false);
    expect(createSeatingTableSchema.safeParse({ name: 'T1', capacity: 8, shape: 'oval' }).success).toBe(false);
    expect(createSeatingTableSchema.safeParse({ name: 'T1\u0007', capacity: 8, shape: 'round' }).success).toBe(false);
    expect(
      createSeatingTableSchema.safeParse({ name: 'T1', capacity: 8, shape: 'round', extraField: true }).success,
    ).toBe(false);
  });

  it('validates updateSeatingTableSchema requires at least one field and valid expectedVersion', () => {
    expect(updateSeatingTableSchema.safeParse({}).success).toBe(false);
    expect(updateSeatingTableSchema.safeParse({ capacity: 10, expectedVersion: 2 }).success).toBe(true);
    expect(updateSeatingTableSchema.safeParse({ notes: null, expectedVersion: 1 }).success).toBe(true);
    expect(updateSeatingTableSchema.safeParse({ expectedVersion: 0, capacity: 10 }).success).toBe(false);
  });

  it('validates assignGuestSeatSchema and bulkAssignSeatingSchema uniqueness and bounds', () => {
    expect(assignGuestSeatSchema.safeParse({ tableId: TABLE_1, seatNumber: 3 }).success).toBe(true);
    expect(assignGuestSeatSchema.safeParse({ tableId: null }).success).toBe(true);
    expect(assignGuestSeatSchema.safeParse({ tableId: 'not-a-uuid' }).success).toBe(false);

    expect(bulkAssignSeatingSchema.safeParse({ tableId: TABLE_1, guestIds: [G_1, G_2] }).success).toBe(true);
    expect(bulkAssignSeatingSchema.safeParse({ tableId: TABLE_1, guestIds: [G_1, G_1] }).success).toBe(false);
    expect(bulkAssignSeatingSchema.safeParse({ tableId: TABLE_1, guestIds: [] }).success).toBe(false);
  });

  it('computes seating statistics strictly from confirmed reception attendees without double-counting', () => {
    const plan = computeSeatingPlan({
      tables: [
        {
          id: TABLE_1,
          name: 'Lakeview 1',
          capacity: 2,
          shape: 'round',
          notes: null,
          event_id: EV_RECEPTION,
          sort_order: 0,
          version: 1,
          archived_at: null,
        },
        {
          id: TABLE_2,
          name: 'Garden 2',
          capacity: 6,
          shape: 'long',
          notes: null,
          event_id: EV_RECEPTION,
          sort_order: 1,
          version: 1,
          archived_at: null,
        },
        {
          id: TABLE_ARCHIVED,
          name: 'Archived Table',
          capacity: 10,
          shape: 'round',
          notes: null,
          event_id: EV_RECEPTION,
          sort_order: 2,
          version: 2,
          archived_at: '2026-08-01T00:00:00Z',
        },
      ],
      assignments: [
        { guest_id: G_1, table_id: TABLE_1, seat_number: 1, assigned_at: '2026-08-02T00:00:00Z' },
        { guest_id: G_PLUS, table_id: TABLE_1, seat_number: 2, assigned_at: '2026-08-02T00:01:00Z' },
        // Stale/invalid assignments to archived table or declined guest must be ignored
        { guest_id: G_DECLINED, table_id: TABLE_2, seat_number: null, assigned_at: '2026-08-02T00:02:00Z' },
        { guest_id: G_2, table_id: TABLE_ARCHIVED, seat_number: null, assigned_at: '2026-08-02T00:03:00Z' },
      ],
      guests: [
        { id: G_1, household_id: HH_1, first_name: 'Elena', last_name: 'Conti', age_group: 'adult', plus_one_of: null, archived_at: null, dietary_notes: 'Shellfish allergy' },
        { id: G_2, household_id: HH_1, first_name: 'Marco', last_name: 'Conti', age_group: 'adult', plus_one_of: null, archived_at: null, dietary_notes: null },
        { id: G_PLUS, household_id: HH_2, first_name: 'Sofia', last_name: 'Neri', age_group: 'adult', plus_one_of: G_1, archived_at: null, dietary_notes: null },
        { id: G_DECLINED, household_id: HH_2, first_name: 'Liam', last_name: 'Declined', age_group: 'adult', plus_one_of: null, archived_at: null, dietary_notes: 'Peanut' },
        { id: G_PENDING, household_id: HH_2, first_name: 'Noah', last_name: 'Pending', age_group: 'adult', plus_one_of: null, archived_at: null, dietary_notes: null },
        { id: G_CEREMONY_ONLY, household_id: HH_2, first_name: 'Clara', last_name: 'Ceremony', age_group: 'adult', plus_one_of: null, archived_at: null, dietary_notes: null },
        { id: G_ARCHIVED, household_id: HH_2, first_name: 'Old', last_name: 'Archived', age_group: 'adult', plus_one_of: null, archived_at: '2026-07-01T00:00:00Z', dietary_notes: null },
      ],
      households: [
        { id: HH_1, name: 'Conti Family' },
        { id: HH_2, name: 'Neri Household' },
      ],
      events: [
        { id: EV_CEREMONY, kind: 'ceremony', title: 'Ceremony', sort_order: 1 },
        { id: EV_RECEPTION, kind: 'reception', title: 'Dinner & Dancing', sort_order: 2 },
      ],
      rsvps: [
        // G_1 attending BOTH ceremony and reception -> counted ONCE
        { id: 'r1c', guest_id: G_1, event_id: EV_CEREMONY, status: 'attending', dietary_restrictions: null, updated_at: '2026-08-01T10:00:00Z' },
        { id: 'r1r', guest_id: G_1, event_id: EV_RECEPTION, status: 'attending', dietary_restrictions: 'Shellfish allergy', updated_at: '2026-08-01T10:05:00Z' },
        { id: 'r2r', guest_id: G_2, event_id: EV_RECEPTION, status: 'attending', dietary_restrictions: null, updated_at: '2026-08-01T10:05:00Z' },
        { id: 'r3r', guest_id: G_PLUS, event_id: EV_RECEPTION, status: 'attending', dietary_restrictions: 'Gluten free', updated_at: '2026-08-01T10:05:00Z' },
        { id: 'r4r', guest_id: G_DECLINED, event_id: EV_RECEPTION, status: 'declined', dietary_restrictions: null, updated_at: '2026-08-01T10:05:00Z' },
        { id: 'r5r', guest_id: G_PENDING, event_id: EV_RECEPTION, status: 'pending', dietary_restrictions: null, updated_at: '2026-08-01T10:05:00Z' },
        // Ceremony-only guest MUST NOT appear in reception seating totals
        { id: 'r6c', guest_id: G_CEREMONY_ONLY, event_id: EV_CEREMONY, status: 'attending', dietary_restrictions: null, updated_at: '2026-08-01T10:05:00Z' },
        { id: 'r7r', guest_id: G_ARCHIVED, event_id: EV_RECEPTION, status: 'attending', dietary_restrictions: null, updated_at: '2026-08-01T10:05:00Z' },
      ],
      mealOptions: [
        { id: M_FISH, label: 'Sea Bass', category: 'fish', active: true, sort_order: 1 },
        { id: M_RETIRED, label: 'Truffle Ravioli', category: 'vegetarian', active: false, sort_order: 2 },
      ],
      mealSelections: [
        { rsvp_id: 'r1r', guest_id: G_1, meal_option_id: M_FISH },
        { rsvp_id: 'r3r', guest_id: G_PLUS, meal_option_id: M_RETIRED },
      ],
      includeDietaryDetails: true,
    });

    expect(plan.tables).toHaveLength(2);
    expect(plan.statistics.confirmedAttendees).toBe(3); // G_1, G_2, G_PLUS
    expect(plan.statistics.seatedAttendees).toBe(2); // G_1, G_PLUS
    expect(plan.statistics.unassignedAttendees).toBe(1); // G_2
    expect(plan.statistics.confirmedPlusOnes).toBe(1);
    expect(plan.statistics.seatedPlusOnes).toBe(1);
    expect(plan.statistics.totalCapacity).toBe(8);
    expect(plan.statistics.occupiedSeats).toBe(2);
    expect(plan.statistics.remainingSeats).toBe(6);
    expect(plan.statistics.fullTablesCount).toBe(1); // TABLE_1 is 2/2
    expect(plan.unassignedGuests.map((g) => g.guestId)).toEqual([G_2]);

    const t1Catering = plan.tableCatering.find((c) => c.tableId === TABLE_1)!;
    expect(t1Catering.occupiedSeats).toBe(2);
    expect(t1Catering.isFull).toBe(true);
    expect(t1Catering.archivedSelectionsCount).toBe(1);
    expect(t1Catering.missingSelections).toBe(0);
    expect(t1Catering.dietaryCount).toBe(2);
    expect(t1Catering.dietaryRedacted).toBe(false);
    expect(t1Catering.dietary).toHaveLength(2);
    expect(t1Catering.cateringNotice).toContain('Confirm ingredients, allergens');
  });

  it('redacts free-text dietary notes when includeDietaryDetails is false (Viewer privacy)', () => {
    const plan = computeSeatingPlan({
      tables: [
        {
          id: TABLE_1,
          name: 'Lakeview 1',
          capacity: 4,
          shape: 'round',
          notes: null,
          event_id: EV_RECEPTION,
          sort_order: 0,
          version: 1,
          archived_at: null,
        },
      ],
      assignments: [{ guest_id: G_1, table_id: TABLE_1, seat_number: null, assigned_at: '2026-08-02T00:00:00Z' }],
      guests: [
        { id: G_1, household_id: HH_1, first_name: 'Elena', last_name: 'Conti', age_group: 'adult', plus_one_of: null, archived_at: null, dietary_notes: 'Severe nut allergy' },
      ],
      households: [{ id: HH_1, name: 'Conti Family' }],
      events: [{ id: EV_RECEPTION, kind: 'reception', title: 'Dinner', sort_order: 1 }],
      rsvps: [{ id: 'r1r', guest_id: G_1, event_id: EV_RECEPTION, status: 'attending', dietary_restrictions: 'Severe nut allergy', updated_at: '2026-08-01T10:05:00Z' }],
      mealOptions: [{ id: M_FISH, label: 'Sea Bass', category: 'fish', active: true, sort_order: 1 }],
      mealSelections: [{ rsvp_id: 'r1r', guest_id: G_1, meal_option_id: M_FISH }],
      includeDietaryDetails: false,
    });

    const t1 = plan.tableCatering[0]!;
    expect(t1.dietaryCount).toBe(1);
    expect(t1.dietaryRedacted).toBe(true);
    expect(t1.dietary).toEqual([]);
    expect(plan.eligibleGuests[0]!.hasDietaryNote).toBe(true);
    expect(plan.eligibleGuests[0]!.dietary).toBeUndefined();
    expect(JSON.stringify(plan)).not.toContain('Severe nut allergy');
  });
});
