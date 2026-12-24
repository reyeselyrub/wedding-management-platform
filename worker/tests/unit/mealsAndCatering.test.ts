import { describe, expect, it } from 'vitest';
import {
  createMealOptionSchema,
  deleteMealOptionQuerySchema,
  reorderMealOptionsSchema,
  updateMealOptionSchema,
} from '../../schemas/meals';
import { computeCateringSummary } from '../../services/mealService';

const M_FISH = '11111111-1111-4111-8111-111111111111';
const M_VEG = '22222222-2222-4222-8222-222222222222';
const M_ARCHIVED_USED = '33333333-3333-4333-8333-333333333333';
const M_ARCHIVED_UNUSED = '44444444-4444-4444-8444-444444444444';

describe('Phase 6A Meal Schemas & Catering Summary Calculations (Unit)', () => {
  it('validates createMealOptionSchema and trims clean values', () => {
    const ok = createMealOptionSchema.safeParse({
      label: '  Tuscan Sea Bass  ',
      description: '  Grilled with herbs  ',
      category: 'fish',
      childrenOnly: false,
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.label).toBe('Tuscan Sea Bass');
      expect(ok.data.description).toBe('Grilled with herbs');
    }
  });

  it('rejects control chars, unknown keys, invalid categories, and oversized labels/descriptions', () => {
    expect(
      createMealOptionSchema.safeParse({ label: 'Bad\u0000Name', category: 'beef' }).success,
    ).toBe(false);
    expect(
      createMealOptionSchema.safeParse({ label: 'x'.repeat(61), category: 'beef' }).success,
    ).toBe(false);
    expect(
      createMealOptionSchema.safeParse({ label: 'Beef', description: 'y'.repeat(141), category: 'beef' }).success,
    ).toBe(false);
    expect(
      createMealOptionSchema.safeParse({ label: 'Beef', category: 'seafood' }).success,
    ).toBe(false);
    expect(
      createMealOptionSchema.safeParse({ label: 'Beef', category: 'beef', weddingId: M_FISH }).success,
    ).toBe(false);
  });

  it('validates updateMealOptionSchema, reorderMealOptionsSchema, and deleteMealOptionQuerySchema', () => {
    expect(updateMealOptionSchema.safeParse({}).success).toBe(false);
    expect(updateMealOptionSchema.safeParse({ active: false, expectedVersion: 2 }).success).toBe(true);
    expect(reorderMealOptionsSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(reorderMealOptionsSchema.safeParse({ ids: [M_FISH, M_VEG] }).success).toBe(true);
    expect(deleteMealOptionQuerySchema.safeParse({ reassignTo: 'none' }).success).toBe(true);
    expect(deleteMealOptionQuerySchema.safeParse({ reassignTo: M_VEG }).success).toBe(true);
    expect(deleteMealOptionQuerySchema.safeParse({ reassignTo: 'not-a-uuid' }).success).toBe(false);
  });

  it('calculates accurate catering totals without double-counting multi-event rows, plus-ones, declined, pending, or archived guests', () => {
    const { summary } = computeCateringSummary({
      mealOptions: [
        { id: M_FISH, label: 'Sea Bass', description: '', category: 'fish', children_only: false, active: true, sort_order: 0 },
        { id: M_VEG, label: 'Risotto', description: '', category: 'vegetarian', children_only: false, active: true, sort_order: 1 },
        { id: M_ARCHIVED_USED, label: 'Retired Duck', description: '', category: 'other', children_only: false, active: false, sort_order: 2 },
        { id: M_ARCHIVED_UNUSED, label: 'Retired Soup', description: '', category: 'other', children_only: false, active: false, sort_order: 3 },
      ],
      households: [{ id: 'hh1', name: 'Conti Family' }],
      guests: [
        // Attending adult with multi-event rows (must NOT be double-counted) + dietary note
        { id: 'g1', household_id: 'hh1', first_name: 'Elena', last_name: 'Conti', plus_one_of: null, archived_at: null, dietary_notes: null },
        // Attending plus-one with archived meal selection + dietary note
        { id: 'g2', household_id: 'hh1', first_name: 'Matteo', last_name: 'Rinaldi', plus_one_of: 'g1', archived_at: null, dietary_notes: null },
        // Attending guest with missing meal selection
        { id: 'g3', household_id: 'hh1', first_name: 'Sofia', last_name: 'Conti', plus_one_of: null, archived_at: null, dietary_notes: null },
        // Declined guest (excluded from confirmed & missing)
        { id: 'g4', household_id: 'hh1', first_name: 'Marco', last_name: 'Conti', plus_one_of: null, archived_at: null, dietary_notes: 'Peanuts' },
        // Pending guest (excluded from confirmed & missing)
        { id: 'g5', household_id: 'hh1', first_name: 'Luca', last_name: 'Conti', plus_one_of: null, archived_at: null, dietary_notes: null },
        // Archived guest (excluded from everything)
        { id: 'g6', household_id: 'hh1', first_name: 'Old', last_name: 'Guest', plus_one_of: null, archived_at: '2026-10-01T00:00:00Z', dietary_notes: 'Old' },
      ],
      rsvps: [
        { id: 'r1a', guest_id: 'g1', status: 'attending', dietary_restrictions: 'Coeliac & dairy free', updated_at: '2026-11-01T10:00:00Z' },
        { id: 'r1b', guest_id: 'g1', status: 'attending', dietary_restrictions: 'Coeliac & dairy free', updated_at: '2026-11-02T10:00:00Z' },
        { id: 'r2', guest_id: 'g2', status: 'attending', dietary_restrictions: 'Nut allergy', updated_at: '2026-11-01T10:00:00Z' },
        { id: 'r3', guest_id: 'g3', status: 'attending', dietary_restrictions: null, updated_at: '2026-11-01T10:00:00Z' },
        { id: 'r4', guest_id: 'g4', status: 'declined', dietary_restrictions: null, updated_at: '2026-11-01T10:00:00Z' },
        { id: 'r6', guest_id: 'g6', status: 'attending', dietary_restrictions: null, updated_at: '2026-11-01T10:00:00Z' },
      ],
      mealSelections: [
        { rsvp_id: 'r1a', guest_id: 'g1', meal_option_id: M_FISH },
        { rsvp_id: 'r1b', guest_id: 'g1', meal_option_id: M_FISH },
        { rsvp_id: 'r2', guest_id: 'g2', meal_option_id: M_ARCHIVED_USED },
        { rsvp_id: 'r6', guest_id: 'g6', meal_option_id: M_VEG },
      ],
      seatingAssignments: [{ guest_id: 'g1', table_id: 't1' }],
      seatingTables: [{ id: 't1', name: 'Olive Table' }],
    });

    expect(summary.confirmedAttendees).toBe(3); // g1, g2, g3 (g6 archived, g4 declined, g5 pending)
    expect(summary.confirmedPlusOnes).toBe(1); // g2
    expect(summary.attendingWithMeal).toBe(2); // g1 + g2
    expect(summary.missingSelections).toBe(1); // g3 only (declined g4 & pending g5 NOT flagged)
    expect(summary.archivedSelectionsCount).toBe(1); // g2
    expect(summary.declinedGuests).toBe(1); // g4
    expect(summary.pendingGuests).toBe(1); // g5

    // Fish category present because a fish option exists
    expect(summary.totals.find((t) => t.category === 'fish')?.count).toBe(1);
    expect(summary.totals.find((t) => t.category === 'other')?.count).toBe(1);

    // byOption keeps archived option with count > 0, hides archived option with count === 0
    expect(summary.byOption.map((o) => o.optionId)).toEqual([M_FISH, M_VEG, M_ARCHIVED_USED]);
    expect(summary.byOption.find((o) => o.optionId === M_ARCHIVED_USED)).toMatchObject({ active: false, count: 1 });

    // Dietary lists 2 unique attending guests (NOT declined g4 or archived g6)
    expect(summary.dietary).toHaveLength(2);
    expect(summary.dietary[0]).toEqual({
      guestId: 'g1',
      guestName: 'Elena Conti',
      householdName: 'Conti Family',
      restriction: 'Coeliac & dairy free',
      mealLabel: 'Sea Bass',
      tableName: 'Olive Table',
    });
  });

  it('omits fish category from totals when no fish option is configured', () => {
    const { summary } = computeCateringSummary({
      mealOptions: [
        { id: M_VEG, label: 'Risotto', description: '', category: 'vegetarian', children_only: false, active: true, sort_order: 0 },
      ],
      households: [],
      guests: [],
      rsvps: [],
      mealSelections: [],
      seatingAssignments: [],
      seatingTables: [],
    });
    expect(summary.totals.some((t) => t.category === 'fish')).toBe(false);
    expect(summary.confirmedAttendees).toBe(0);
    expect(summary.missingSelections).toBe(0);
  });
});
