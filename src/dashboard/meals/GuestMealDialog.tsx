import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { SelectField, TextArea } from '@/components/ui/Field';
import { useWedding } from '@/context/WeddingContext';
import { isMealActive } from '@/domain/meals';
import { guestService } from '@/services';
import { errorMessage, isServiceError } from '@/services/errors';
import type { GuestRow, MealOption } from '@/types';
import styles from '../dashboard.module.css';

/** Options an admin may pick for this guest: active, age-appropriate, plus their current choice. */
export function mealChoicesFor(meals: MealOption[], ageGroup: 'adult' | 'child', currentId?: string) {
  return meals
    .filter((m) => (isMealActive(m) || m.id === currentId) && (ageGroup === 'child' || !m.childrenOnly))
    .map((m) => ({ value: m.id, label: isMealActive(m) ? m.label : `${m.label} (no longer offered)` }));
}

/** Change one attending guest's meal and dietary note (e.g. after a phone call). */
export function GuestMealDialog({ row, onClose, onSaved }: { row: GuestRow; onClose: () => void; onSaved: () => void }) {
  const w = useWedding();
  const [meal, setMeal] = useState(row.mealOptionId ?? '');
  const [dietary, setDietary] = useState(row.dietary ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setFormError(null);
    try {
      await guestService.updateGuestResponse(row.guest.id, { mealOptionId: meal || null, dietaryRestrictions: dietary });
      onSaved();
    } catch (e) {
      if (isServiceError(e) && e.code === 'VALIDATION') setErrors(e.fieldErrors);
      else setFormError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Meal for ${row.guest.firstName} ${row.guest.lastName}`}
      description={`${row.household.name} · the change is saved to their RSVP and noted in the household history.`}
      footer={
        <>
          <Button look="app" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button look="app" loading={busy} onClick={save}>
            Save meal
          </Button>
        </>
      }
    >
      <form
        className={styles.formGrid}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <SelectField
          label="Meal"
          className={styles.full}
          placeholder="No meal chosen yet"
          options={mealChoicesFor(w.meals, row.guest.ageGroup, row.mealOptionId)}
          value={meal}
          onChange={(e) => setMeal(e.target.value)}
          error={errors.meal}
        />
        <TextArea label="Dietary restrictions" optional className={styles.full} value={dietary} limit={w.rsvp.limits.dietary} onChange={(e) => setDietary(e.target.value)} error={errors.dietary} />
        {formError && (
          <p role="alert" className={styles.full} style={{ color: 'var(--color-danger)' }}>
            {formError}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
