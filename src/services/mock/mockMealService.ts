import { MEAL_CATEGORY_LABELS, MEAL_LIMITS, isMealActive, mealSelectionCounts } from '@/domain/meals';
import type { MealCategory, MealOption } from '@/types';
import { clock } from '@/utils/clock';
import { createId } from '@/utils/ids';
import type { MealOptionInput, MealOptionWithUsage, MealService } from '../contracts';
import { ServiceError } from '../errors';
import { getDb, mutate } from './db';
import type { MockDatabase } from './schema';
import { clone, simulateRequest } from './network';
import { actorFromSession, requireSession } from './session';

/**
 * Menu options live on the wedding record (`wedding.meals`), the same list
 * the guest RSVP form reads, so a change here is what guests see next time
 * the site loads. Counts are always derived from RSVPs, never stored.
 * Phase 2: `/api/meal-options` (see BACKEND_INTEGRATION.md).
 */

const CATEGORIES = Object.keys(MEAL_CATEGORY_LABELS) as MealCategory[];

function validate(input: Partial<MealOptionInput>, db: MockDatabase, selfId?: string) {
  const errors: Record<string, string> = {};
  if (input.label !== undefined) {
    const label = input.label.trim();
    if (!label) errors.label = 'Give the option a name.';
    else if (label.length > MEAL_LIMITS.label) errors.label = `Keep the name under ${MEAL_LIMITS.label} characters.`;
    else if (db.wedding.meals.some((m) => m.id !== selfId && m.label.trim().toLowerCase() === label.toLowerCase()))
      errors.label = 'There is already an option with this name.';
  }
  if (input.description !== undefined && input.description.trim().length > MEAL_LIMITS.description)
    errors.description = `Keep the description under ${MEAL_LIMITS.description} characters.`;
  if (input.category !== undefined && !CATEGORIES.includes(input.category)) errors.category = 'Choose a category.';
  if (Object.keys(errors).length) throw new ServiceError('VALIDATION', 'Please check the highlighted fields.', errors);
}

function log(db: MockDatabase, session: ReturnType<typeof requireSession>, summary: string) {
  db.audit.push({ id: createId('evt'), type: 'meal.updated', at: new Date(clock.now()).toISOString(), actor: actorFromSession(session), summary });
}

export const mockMealService: MealService = {
  async listMealOptions(): Promise<MealOptionWithUsage[]> {
    await simulateRequest();
    requireSession();
    const db = getDb();
    const counts = mealSelectionCounts(db.rsvps);
    return clone(db.wedding.meals.map((m) => ({ ...m, active: isMealActive(m), selections: counts.get(m.id) ?? 0 })));
  },

  async createMealOption(input: MealOptionInput): Promise<MealOption> {
    await simulateRequest();
    const session = requireSession('website.edit');
    validate(input, getDb());
    return mutate((db) => {
      const option: MealOption = {
        id: createId('meal'),
        label: input.label.trim(),
        description: input.description.trim(),
        category: input.category,
        ...(input.childrenOnly ? { childrenOnly: true } : {}),
        active: true,
      };
      db.wedding.meals.push(option);
      log(db, session, `Added menu option “${option.label}”`);
      return clone(option);
    });
  },

  async updateMealOption(id, input): Promise<MealOption> {
    await simulateRequest();
    const session = requireSession('website.edit');
    validate(input, getDb(), id);
    return mutate((db) => {
      const option = db.wedding.meals.find((m) => m.id === id);
      if (!option) throw new ServiceError('NOT_FOUND', 'This menu option no longer exists.');
      const wasActive = isMealActive(option);
      if (input.label !== undefined) option.label = input.label.trim();
      if (input.description !== undefined) option.description = input.description.trim();
      if (input.category !== undefined) option.category = input.category;
      if (input.childrenOnly !== undefined) {
        if (input.childrenOnly) option.childrenOnly = true;
        else delete option.childrenOnly;
      }
      if (input.active !== undefined) option.active = input.active;
      const summary =
        input.active !== undefined && input.active !== wasActive
          ? `${input.active ? 'Reactivated' : 'Deactivated'} menu option “${option.label}”`
          : `Edited menu option “${option.label}”`;
      log(db, session, summary);
      return clone(option);
    });
  },

  async reorderMealOptions(ids: string[]): Promise<MealOption[]> {
    await simulateRequest(150, 350);
    const session = requireSession('website.edit');
    return mutate((db) => {
      const current = db.wedding.meals;
      if (ids.length !== current.length || !current.every((m) => ids.includes(m.id)))
        throw new ServiceError('CONFLICT', 'The menu changed in the meantime. Please refresh and try again.');
      db.wedding.meals = ids.map((id) => current.find((m) => m.id === id)!);
      log(db, session, 'Reordered the menu options');
      return clone(db.wedding.meals);
    });
  },

  async deleteMealOption(id, options = {}): Promise<void> {
    await simulateRequest();
    const session = requireSession('website.edit');
    mutate((db) => {
      const option = db.wedding.meals.find((m) => m.id === id);
      if (!option) throw new ServiceError('NOT_FOUND', 'This menu option no longer exists.');
      const inUse = mealSelectionCounts(db.rsvps).get(id) ?? 0;
      const reassign = 'reassignTo' in options;
      if (inUse > 0 && !reassign)
        throw new ServiceError(
          'CONFLICT',
          `${inUse} ${inUse === 1 ? 'guest has' : 'guests have'} chosen “${option.label}”. Deactivate it instead, or move ${inUse === 1 ? 'that guest' : 'those guests'} to another option first.`,
        );
      const target = options.reassignTo ? db.wedding.meals.find((m) => m.id === options.reassignTo && m.id !== id) : undefined;
      if (options.reassignTo && !target) throw new ServiceError('VALIDATION', 'Choose another menu option to move guests to.', { reassignTo: 'Choose an option.' });

      const now = new Date(clock.now()).toISOString();
      if (inUse > 0) {
        for (const rsvp of db.rsvps) {
          let touched = false;
          for (const r of rsvp.responses)
            if (r.mealOptionId === id) {
              if (target) r.mealOptionId = target.id;
              else delete r.mealOptionId;
              touched = true;
            }
          if (rsvp.plusOne?.mealOptionId === id) {
            if (target) rsvp.plusOne.mealOptionId = target.id;
            else delete rsvp.plusOne.mealOptionId;
            touched = true;
          }
          if (touched) {
            rsvp.updatedAt = now;
            rsvp.revision += 1;
            db.audit.push({
              id: createId('evt'),
              type: 'rsvp.updated',
              at: now,
              actor: actorFromSession(session),
              householdId: rsvp.householdId,
              invitationId: rsvp.invitationId,
              summary: target ? `Meal changed from “${option.label}” to “${target.label}” (menu option removed)` : `Meal “${option.label}” cleared (menu option removed)`,
            });
          }
        }
      }
      db.wedding.meals = db.wedding.meals.filter((m) => m.id !== id);
      log(db, session, `Deleted menu option “${option.label}”${inUse ? ` and ${target ? `moved ${inUse} guest(s) to “${target.label}”` : `cleared ${inUse} guest selection(s)`}` : ''}`);
    });
  },
};
