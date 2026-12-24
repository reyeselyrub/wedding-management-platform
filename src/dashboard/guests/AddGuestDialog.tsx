import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Checkbox, ChoiceGroup, SelectField, TextArea, TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { appConfig } from '@/config/app.config';
import { useWedding } from '@/context/WeddingContext';
import { isDemoRuntime } from '@/demo/runtime';
import { guestService, type CreateGuestsResult, type NewGuestInput } from '@/services';
import { errorMessage, isServiceError } from '@/services/errors';
import type { GuestRsvpStatus, Household } from '@/types';
import { mealChoicesFor } from '../meals/GuestMealDialog';
import styles from '../dashboard.module.css';
import a from './addGuest.module.css';

type Person = Required<Pick<NewGuestInput, 'firstName' | 'lastName' | 'email' | 'phone' | 'notes' | 'mealOptionId' | 'dietaryRestrictions' | 'dietaryNotes'>> & {
  key: number;
  ageGroup: 'adult' | 'child';
  rsvpStatus: GuestRsvpStatus;
};

let nextKey = 1;
const blankPerson = (lastName = ''): Person => ({
  key: nextKey++,
  firstName: '',
  lastName,
  email: '',
  phone: '',
  notes: '',
  ageGroup: 'adult',
  rsvpStatus: 'pending',
  mealOptionId: '',
  dietaryRestrictions: '',
  dietaryNotes: '',
});

/**
 * Manually add guests without a spreadsheet. Uses the same data model and
 * rules as the import: a new invitation group gets its own invitation link;
 * adding to an existing group shares that group's invitation, while each
 * person keeps their own RSVP answer and meal.
 */
export function AddGuestDialog({
  households,
  onClose,
  onSaved,
}: {
  households: Household[];
  onClose: () => void;
  onSaved: (result: CreateGuestsResult) => void;
}) {
  const w = useWedding();
  const demoMode = isDemoRuntime && appConfig.demoMode;
  const [groupKind, setGroupKind] = useState<'new' | 'existing'>('new');
  const [groupName, setGroupName] = useState('');
  const [salutation, setSalutation] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [householdId, setHouseholdId] = useState('');
  const [plusOne, setPlusOne] = useState(false);
  const [people, setPeople] = useState<Person[]>(() => [blankPerson()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [duplicates, setDuplicates] = useState<Record<string, string> | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const existing = households.find((h) => h.id === householdId);
  const sortedHouseholds = useMemo(() => [...households].sort((x, y) => x.name.localeCompare(y.name)), [households]);
  const update = (key: number, patch: Partial<Person>) => {
    setPeople((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));
    setDuplicates(null);
  };

  const save = async (allowDuplicates = false) => {
    setBusy(true);
    setFormError(null);
    setErrors({});
    try {
      const parsedTags = Array.from(
        new Set(
          tagsRaw
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
        ),
      );
      const result = await guestService.createGuests({
        household:
          groupKind === 'new'
            ? { kind: 'new', name: groupName, salutation, tags: parsedTags }
            : { kind: 'existing', householdId },
        plusOneAllowed: groupKind === 'existing' ? plusOne || !!existing?.plusOneAllowed : plusOne,
        allowDuplicates,
        guests: people.map(({ key: _key, ...p }) => ({
          ...p,
          rsvpStatus: demoMode ? p.rsvpStatus : 'pending',
          mealOptionId: demoMode && p.rsvpStatus === 'attending' && p.mealOptionId ? p.mealOptionId : undefined,
          dietaryRestrictions: demoMode && p.rsvpStatus === 'attending' ? p.dietaryRestrictions || p.dietaryNotes : undefined,
          dietaryNotes: p.dietaryNotes || p.dietaryRestrictions || undefined,
        })),
      });
      onSaved(result);
    } catch (e) {
      if (isServiceError(e) && e.code === 'VALIDATION') {
        setErrors(e.fieldErrors);
        setFormError(Object.keys(e.fieldErrors).length ? null : e.message);
      } else if (isServiceError(e) && e.code === 'CONFLICT') setDuplicates(e.fieldErrors);
      else setFormError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const count = people.length;
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title="Add guest"
      description="Add one person, or a whole invitation such as a couple and their children. Each person keeps their own RSVP and meal."
      footer={
        <>
          <Button look="app" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {duplicates ? (
            <Button look="app" variant="secondary" loading={busy} onClick={() => void save(true)}>
              Add anyway
            </Button>
          ) : (
            <Button look="app" icon="plus" loading={busy} onClick={() => void save()}>
              {count === 1 ? 'Add guest' : `Add ${count} guests`}
            </Button>
          )}
        </>
      }
    >
      <form
        className={a.form}
        onSubmit={(e) => {
          e.preventDefault();
          void save(!!duplicates);
        }}
        noValidate
      >
        <p className={a.required}>Only first and last name are required. Everything else can be added later.</p>

        <fieldset className={a.section}>
          <legend className={a.sectionTitle}>Invitation</legend>
          <ChoiceGroup
            legend="Invitation group"
            name="group-kind"
            value={groupKind}
            onChange={(v) => {
              setGroupKind(v);
              setErrors({});
            }}
            options={[
              { value: 'new', label: 'New invitation', description: 'Creates a new household with its own invitation link.' },
              { value: 'existing', label: 'Add to an existing invitation', description: 'Joins a household already on your list and shares its link.' },
            ]}
          />
          {groupKind === 'new' ? (
            <div className={a.grid}>
              <TextField
                label="Household or group name"
                hint="For your list, e.g. “Moretti family”."
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                error={errors.householdName}
              />
              <TextField
                label="Greeting on the invitation"
                optional
                hint="Leave empty to use first names, e.g. “Anna & Luca”."
                value={salutation}
                onChange={(e) => setSalutation(e.target.value)}
              />
              <TextField
                label="Tags"
                optional
                className={a.full}
                hint="Comma-separated labels for filtering, e.g. family, college."
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
              />
            </div>
          ) : (
            <SelectField
              label="Household"
              placeholder="Choose a household…"
              options={sortedHouseholds.map((h) => ({ value: h.id, label: `${h.name} (${h.salutation})` }))}
              value={householdId}
              onChange={(e) => setHouseholdId(e.target.value)}
              error={errors.household}
            />
          )}
          {groupKind === 'existing' && existing?.plusOneAllowed ? (
            <p className={styles.muted} style={{ fontSize: '0.85rem' }}>
              This invitation already includes a plus-one.
            </p>
          ) : (
            <Checkbox
              label="Allow a plus-one"
              description="Adds one extra seat the guests can name when they RSVP."
              checked={plusOne}
              onChange={(e) => setPlusOne(e.target.checked)}
            />
          )}
        </fieldset>

        <fieldset className={a.section}>
          <legend className={a.sectionTitle}>{count === 1 ? 'Guest' : `Guests (${count})`}</legend>
          {duplicates && (
            <div className={styles.notice} role="alert">
              <Icon name="alert" size={16} />
              <div>
                <strong>Some of these guests may already be on your list.</strong>
                <ul className={a.required} style={{ margin: '0.35rem 0 0', paddingLeft: '1.1rem' }}>
                  {Object.entries(duplicates).map(([k, v]) => {
                    const p = people[Number(k.split('.')[1])];
                    return (
                      <li key={k}>
                        {p ? `${p.firstName} ${p.lastName}: ` : ''}
                        {v}
                      </li>
                    );
                  })}
                </ul>
                <p style={{ marginTop: '0.35rem' }}>Check the names, or choose “Add anyway” if they really are different people.</p>
              </div>
            </div>
          )}
          {people.map((p, i) => {
            const k = (f: string) => errors[`guest.${i}.${f}`];
            return (
              <div key={p.key} className={a.person} data-duplicate={duplicates?.[`guest.${i}`] ? true : undefined}>
                {count > 1 && (
                  <div className={a.personHead}>
                    <span className={a.personTitle}>Person {i + 1}</span>
                    <Button look="app" variant="ghost" size="sm" icon="trash" onClick={() => setPeople((ps) => ps.filter((x) => x.key !== p.key))}>
                      Remove
                    </Button>
                  </div>
                )}
                <div className={a.grid}>
                  <TextField label="First name" autoComplete="off" value={p.firstName} onChange={(e) => update(p.key, { firstName: e.target.value })} error={k('firstName')} />
                  <TextField label="Last name" autoComplete="off" value={p.lastName} onChange={(e) => update(p.key, { lastName: e.target.value })} error={k('lastName')} />
                  <TextField label="Email" type="email" optional autoComplete="off" value={p.email} onChange={(e) => update(p.key, { email: e.target.value })} error={k('email')} />
                  <TextField label="Phone" type="tel" optional autoComplete="off" value={p.phone} onChange={(e) => update(p.key, { phone: e.target.value })} />
                  <SelectField
                    label="Adult or child"
                    options={[
                      { value: 'adult', label: 'Adult' },
                      { value: 'child', label: 'Child' },
                    ]}
                    value={p.ageGroup}
                    onChange={(e) => update(p.key, { ageGroup: e.target.value as Person['ageGroup'], mealOptionId: '' })}
                  />
                  {demoMode ? (
                    <>
                      <SelectField
                        label="RSVP status"
                        hint="Leave as pending unless they have already replied to you."
                        options={[
                          { value: 'pending', label: 'Pending (awaiting reply)' },
                          { value: 'attending', label: 'Attending' },
                          { value: 'declined', label: 'Declined' },
                        ]}
                        value={p.rsvpStatus}
                        onChange={(e) => update(p.key, { rsvpStatus: e.target.value as GuestRsvpStatus })}
                      />
                      {p.rsvpStatus === 'attending' && (
                        <>
                          <SelectField
                            label="Meal"
                            optional
                            placeholder="Not chosen yet"
                            options={mealChoicesFor(w.meals, p.ageGroup)}
                            value={p.mealOptionId}
                            onChange={(e) => update(p.key, { mealOptionId: e.target.value })}
                            error={k('meal')}
                          />
                          <TextField
                            label="Dietary restrictions"
                            optional
                            value={p.dietaryRestrictions}
                            maxLength={w.rsvp.limits.dietary}
                            onChange={(e) => update(p.key, { dietaryRestrictions: e.target.value, dietaryNotes: e.target.value })}
                            error={k('dietary')}
                          />
                        </>
                      )}
                    </>
                  ) : (
                    <TextField
                      label="Dietary notes"
                      optional
                      hint="Allergies or dietary needs known ahead of RSVP."
                      value={p.dietaryNotes}
                      maxLength={w.rsvp.limits.dietary}
                      onChange={(e) => update(p.key, { dietaryNotes: e.target.value })}
                      error={k('dietaryNotes') ?? k('dietary')}
                    />
                  )}
                  <TextArea label="Private notes" optional className={a.full} rows={2} value={p.notes} limit={500} onChange={(e) => update(p.key, { notes: e.target.value })} error={k('notes')} hint="Only visible to your team." />
                </div>
              </div>
            );
          })}
          <Button look="app" variant="secondary" size="sm" icon="plus" className={a.addPerson} onClick={() => setPeople((ps) => [...ps, blankPerson(ps[0]?.lastName ?? '')])}>
            Add another person to this invitation
          </Button>
        </fieldset>

        {formError && (
          <p role="alert" style={{ color: 'var(--color-danger)' }}>
            {formError}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
