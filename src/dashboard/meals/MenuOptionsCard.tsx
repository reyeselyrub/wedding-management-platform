import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Checkbox, ChoiceGroup, SelectField, TextArea, TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { isMealActive, MEAL_CATEGORY_LABELS, MEAL_LIMITS } from '@/domain/meals';
import { mealService, type MealOptionInput, type MealOptionWithUsage } from '@/services';
import { errorMessage, isServiceError } from '@/services/errors';
import type { MealCategory } from '@/types';
import styles from '../dashboard.module.css';
import m from './meals.module.css';

const CATEGORY_OPTIONS = (Object.keys(MEAL_CATEGORY_LABELS) as MealCategory[]).map((c) => ({ value: c, label: MEAL_CATEGORY_LABELS[c] }));

/**
 * Menu options manager. Edits `wedding.meals` through `mealService`, the same
 * list the guest RSVP form reads. Selection counts are read-only: they come
 * from guests' RSVPs.
 */
export function MenuOptionsCard({ options, onChanged }: { options: MealOptionWithUsage[]; onChanged: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const canEdit = can('website.edit');
  const [editing, setEditing] = useState<MealOptionWithUsage | 'new' | null>(null);
  const [deleting, setDeleting] = useState<MealOptionWithUsage | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const run = async (id: string, fn: () => Promise<unknown>, success: string) => {
    setBusyId(id);
    try {
      await fn();
      toast(success);
      onChanged();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const move = (index: number, delta: -1 | 1) => {
    const ids = options.map((o) => o.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + delta, 0, id!);
    void run(id!, () => mealService.reorderMealOptions(ids), 'Menu order updated');
  };

  return (
    <section className={styles.card} aria-labelledby="menu-options">
      <div className={`${styles.cardHeader} ${m.cardHeaderWrap}`}>
        <h2 id="menu-options" className={styles.cardTitle}>
          Menu options
        </h2>
        <div className={m.cardActions}>
          <Button look="app" variant="secondary" size="sm" icon="eye" onClick={() => setPreviewing(true)}>
            Preview guest view
          </Button>
          {canEdit && (
            <Button look="app" size="sm" icon="plus" onClick={() => setEditing('new')}>
              Add option
            </Button>
          )}
        </div>
      </div>
      <p className={m.hint}>
        These are the choices guests see in the RSVP form, in this order. Deactivated options are hidden from new replies, but guests who already chose them keep their choice.
      </p>

      {options.length ? (
        <ol className={m.options}>
          {options.map((o, i) => {
            const active = isMealActive(o);
            const busy = busyId === o.id;
            return (
              <li key={o.id} className={m.option} data-inactive={!active || undefined}>
                <div className={m.order}>
                  <button type="button" className={styles.actionButton} disabled={!canEdit || i === 0 || !!busyId} onClick={() => move(i, -1)} aria-label={`Move ${o.label} up`} title="Move up">
                    <Icon name="chevronDown" size={16} style={{ transform: 'rotate(180deg)' }} />
                  </button>
                  <button type="button" className={styles.actionButton} disabled={!canEdit || i === options.length - 1 || !!busyId} onClick={() => move(i, 1)} aria-label={`Move ${o.label} down`} title="Move down">
                    <Icon name="chevronDown" size={16} />
                  </button>
                </div>
                <div className={m.optionText}>
                  <span className={m.optionName}>
                    {o.label}
                    {!active && <span className={m.tagMuted}>Hidden from guests</span>}
                    {o.childrenOnly && <span className={m.tag}>Children only</span>}
                  </span>
                  {o.description && <span className={m.optionDesc}>{o.description}</span>}
                  <span className={m.optionMeta}>
                    <span>{MEAL_CATEGORY_LABELS[o.category]}</span>
                    <span>
                      {o.selections} {o.selections === 1 ? 'guest has' : 'guests have'} chosen this
                    </span>
                  </span>
                </div>
                {canEdit && (
                  <div className={m.actions}>
                    <button type="button" className={styles.actionButton} disabled={busy} onClick={() => setEditing(o)} aria-label={`Edit ${o.label}`} title="Edit">
                      <Icon name="edit" size={17} />
                    </button>
                    <Button
                      look="app"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          o.id,
                          () => mealService.updateMealOption(o.id, { active: !active, ...(o.version ? { expectedVersion: o.version } : {}) }),
                          active ? `“${o.label}” is now hidden from guests` : `“${o.label}” is offered to guests again`,
                        )
                      }
                      aria-label={active ? `Deactivate ${o.label}` : `Reactivate ${o.label}`}
                      title={active ? 'Hide from the RSVP form; existing choices are kept' : 'Offer to guests again'}
                    >
                      {active ? 'Deactivate' : 'Reactivate'}
                    </Button>
                    <button type="button" className={styles.actionButton} disabled={busy} onClick={() => setDeleting(o)} aria-label={`Delete ${o.label}`} title="Delete">
                      <Icon name="trash" size={17} />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className={styles.muted}>No menu options yet. Add the first one so guests can choose a meal.</p>
      )}

      {editing && (
        <MealOptionDialog
          option={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(label) => {
            toast(editing === 'new' ? `“${label}” added to the menu` : `“${label}” updated`);
            setEditing(null);
            onChanged();
          }}
        />
      )}
      {deleting && (
        <DeleteMealDialog
          option={deleting}
          others={options.filter((o) => o.id !== deleting.id)}
          onClose={() => setDeleting(null)}
          onDone={(msg) => {
            toast(msg);
            setDeleting(null);
            onChanged();
          }}
        />
      )}
      {previewing && <GuestViewPreview options={options} onClose={() => setPreviewing(false)} />}
    </section>
  );
}

function MealOptionDialog({ option, onClose, onSaved }: { option: MealOptionWithUsage | null; onClose: () => void; onSaved: (label: string) => void }) {
  const [form, setForm] = useState<MealOptionInput>({
    label: option?.label ?? '',
    description: option?.description ?? '',
    category: option?.category ?? 'other',
    childrenOnly: !!option?.childrenOnly,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setFormError(null);
    try {
      const saved = option
        ? await mealService.updateMealOption(option.id, { ...form, ...(option.version ? { expectedVersion: option.version } : {}) })
        : await mealService.createMealOption(form);
      onSaved(saved.label);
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
      title={option ? `Edit “${option.label}”` : 'Add a menu option'}
      description="Guests see the name and description when they choose their meal."
      footer={
        <>
          <Button look="app" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button look="app" loading={busy} onClick={save}>
            {option ? 'Save changes' : 'Add option'}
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
        <TextField label="Name" className={styles.full} value={form.label} maxLength={MEAL_LIMITS.label} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} error={errors.label} />
        <TextArea
          label="Description"
          optional
          className={styles.full}
          value={form.description}
          limit={MEAL_LIMITS.description}
          onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          error={errors.description}
          hint="A short line for guests, e.g. the main ingredients."
        />
        <SelectField
          label="Category"
          hint="Used for the caterer totals."
          options={CATEGORY_OPTIONS}
          value={form.category}
          onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as MealCategory }))}
          error={errors.category}
        />
        <Checkbox
          label="Children only"
          description="Only offered to guests marked as children."
          checked={!!form.childrenOnly}
          onChange={(e) => setForm((f) => ({ ...f, childrenOnly: e.target.checked }))}
        />
        {option && option.selections > 0 && (
          <p className={`${styles.notice} ${styles.full}`}>
            <Icon name="info" size={16} />
            <span>
              {option.selections} {option.selections === 1 ? 'guest has' : 'guests have'} already chosen this option. Renaming it updates what they see; their choice is kept.
            </span>
          </p>
        )}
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

/**
 * Deleting an option guests have chosen would silently drop their RSVP data,
 * so the dialog steers to "deactivate" and only deletes after an explicit
 * reassignment.
 */
function DeleteMealDialog({ option, others, onClose, onDone }: { option: MealOptionWithUsage; others: MealOptionWithUsage[]; onClose: () => void; onDone: (msg: string) => void }) {
  const inUse = option.selections > 0;
  const [mode, setMode] = useState<'deactivate' | 'reassign'>('deactivate');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targets = others.filter((o) => isMealActive(o) && (option.childrenOnly || !o.childrenOnly));

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      if (inUse && mode === 'deactivate') {
        await mealService.updateMealOption(option.id, { active: false });
        onDone(`“${option.label}” is now hidden from guests. Existing choices are kept.`);
      } else if (inUse) {
        if (!target) {
          setError('Choose the option to move these guests to.');
          return;
        }
        await mealService.deleteMealOption(option.id, { reassignTo: target });
        onDone(`“${option.label}” deleted. ${option.selections} guest(s) moved to “${others.find((o) => o.id === target)?.label}”.`);
      } else {
        await mealService.deleteMealOption(option.id);
        onDone(`“${option.label}” deleted`);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={`Delete “${option.label}”?`}
      footer={
        <>
          <Button look="app" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button look="app" variant={inUse && mode === 'deactivate' ? 'primary' : 'danger'} loading={busy} onClick={confirm}>
            {!inUse ? 'Delete option' : mode === 'deactivate' ? 'Deactivate instead' : 'Move guests and delete'}
          </Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: '1rem', fontSize: '0.9rem' }}>
        {inUse ? (
          <>
            <p className={styles.dangerNotice}>
              <Icon name="alert" size={16} />
              <span>
                <strong>
                  {option.selections} {option.selections === 1 ? 'guest has' : 'guests have'} chosen this meal.
                </strong>{' '}
                Deleting it would remove their choice from their RSVP. Choose what should happen instead.
              </span>
            </p>
            <ChoiceGroup
              legend="What should happen?"
              name="meal-delete-mode"
              columns={1}
              value={mode}
              onChange={setMode}
              options={[
                { value: 'deactivate', label: 'Deactivate it (recommended)', description: 'Hidden from new RSVPs. Guests who chose it keep their meal and it stays in the counts.' },
                { value: 'reassign', label: 'Move these guests to another option, then delete', description: "Their RSVP is updated and the change is recorded in each household's history." },
              ]}
            />
            {mode === 'reassign' && (
              <SelectField
                label="Move guests to"
                placeholder="Choose an option…"
                options={targets.map((o) => ({ value: o.id, label: o.label }))}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            )}
          </>
        ) : (
          <p>No guest has chosen this option, so it can be deleted safely. Guests will no longer see it in the RSVP form.</p>
        )}
        {error && (
          <p role="alert" style={{ color: 'var(--color-danger)' }}>
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function GuestViewPreview({ options, onClose }: { options: MealOptionWithUsage[]; onClose: () => void }) {
  const active = options.filter(isMealActive);
  const adult = active.filter((o) => !o.childrenOnly);
  return (
    <Dialog open onClose={onClose} title="What guests see" description="The meal choices in the RSVP form, in this order." size="lg">
      <div className={m.preview}>
        {[
          { title: 'For adults', list: adult },
          { title: 'For children', list: active },
        ].map((g) => (
          <div key={g.title} className={m.previewPaper}>
            <p className={m.previewTitle}>{g.title}</p>
            {g.list.length ? (
              <ol className={m.previewList}>
                {g.list.map((o) => (
                  <li key={o.id}>
                    <strong>{o.label}</strong>
                    {o.description && <span>{o.description}</span>}
                  </li>
                ))}
              </ol>
            ) : (
              <p className={styles.muted}>No options are active, so guests can’t choose a meal yet.</p>
            )}
          </div>
        ))}
        {options.length > active.length && (
          <p className={styles.muted}>
            Hidden from guests: {options.filter((o) => !isMealActive(o)).map((o) => o.label).join(', ')}.
          </p>
        )}
      </div>
    </Dialog>
  );
}
