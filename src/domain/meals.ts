import type { MealCategory, MealOption, RSVP } from '@/types';

/**
 * Menu-option rules shared by the RSVP form, the dashboard and the mock
 * server (Phase 2: port to the API alongside rsvpValidation).
 */

export const MEAL_CATEGORY_LABELS: Record<MealCategory, string> = {
  chicken: 'Chicken',
  beef: 'Beef',
  fish: 'Fish',
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
  kids: 'Kids meal',
  other: 'Other',
};

export const MEAL_LIMITS = { label: 60, description: 140 } as const;

/** Older saved data has no `active` flag: treat it as active. */
export const isMealActive = (m: MealOption) => m.active !== false;

/** Meal ids a household has already chosen (kept valid even if later deactivated). */
export function chosenMealIds(rsvp: Pick<RSVP, 'responses' | 'plusOne'> | null | undefined): Set<string> {
  const ids = new Set<string>();
  rsvp?.responses.forEach((r) => r.mealOptionId && ids.add(r.mealOptionId));
  if (rsvp?.plusOne?.mealOptionId) ids.add(rsvp.plusOne.mealOptionId);
  return ids;
}

/**
 * The options a household may choose from: every active option, plus any
 * deactivated option one of its guests already picked (so editing an RSVP
 * never silently loses an existing selection).
 */
export function mealsOfferedTo(meals: MealOption[], rsvp?: Pick<RSVP, 'responses' | 'plusOne'> | null): MealOption[] {
  const keep = chosenMealIds(rsvp);
  return meals.filter((m) => isMealActive(m) || keep.has(m.id));
}

/** Number of guests (members and plus-ones) whose RSVP uses each meal id. */
export function mealSelectionCounts(rsvps: Array<Pick<RSVP, 'responses' | 'plusOne'>>): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (id?: string) => id && counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const r of rsvps) {
    r.responses.forEach((x) => x.attending && add(x.mealOptionId));
    add(r.plusOne?.mealOptionId);
  }
  return counts;
}
