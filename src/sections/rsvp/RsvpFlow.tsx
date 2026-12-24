import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Checkbox, ChoiceGroup, SelectField, TextArea, TextField } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { useWedding } from '@/context/WeddingContext';
import { mealsOfferedTo } from '@/domain/meals';
import {
  draftToSubmission,
  fieldKey,
  seatsRequested,
  validateAttendance,
  validateDetails,
  validateDraft,
  validateExtras,
  type RsvpFieldErrors,
} from '@/domain/rsvpValidation';
import { rsvpService } from '@/services';
import { errorMessage, isServiceError } from '@/services/errors';
import type { InvitationContext, RSVP } from '@/types';
import { coupleNames } from '@/utils/format';
import { RsvpSummary } from './RsvpSummary';
import { ErrorSummary } from './ErrorSummary';
import { useRsvpDraft } from './useRsvpDraft';
import styles from './Rsvp.module.css';

type Step = 'attendance' | 'details' | 'extras' | 'review';
const STEP_LABELS: Record<Step, string> = { attendance: 'Attendance', details: 'Meals', extras: 'Notes', review: 'Review' };

interface RsvpFlowProps {
  token: string | null;
  invitation: InvitationContext;
  onSubmitted: (rsvp: RSVP) => void;
  onCancel?: () => void;
  onReloadLatest?: () => void;
}

export function RsvpFlow({ token, invitation, onSubmitted, onCancel, onReloadLatest }: RsvpFlowProps) {
  const w = useWedding();
  const { draft, updateGuest, update, updatePlusOne } = useRsvpDraft(invitation);
  const [step, setStep] = useState<Step>('attendance');
  const [errors, setErrors] = useState<RsvpFieldErrors>({});
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  const idempotencyKeyRef = useRef<string | null>(null);
  const draftSignature = useMemo(() => JSON.stringify(draft), [draft]);

  // Reset per-attempt idempotency key whenever the guest modifies any answer,
  // while keeping the exact same key across double-clicks or network retries.
  useEffect(() => {
    idempotencyKeyRef.current = null;
  }, [draftSignature]);

  const anyAttending = draft.guests.some((g) => g.attending);
  const steps: Step[] = anyAttending || draft.guests.some((g) => g.attending === null) ? ['attendance', 'details', 'extras', 'review'] : ['attendance', 'extras', 'review'];
  const stepIndex = steps.indexOf(step);
  const memberName = (id: string) => {
    const m = invitation.members.find((x) => x.guestId === id);
    return m ? `${m.firstName} ${m.lastName}` : 'Guest';
  };
  const labels = useMemo(() => {
    const l: Record<string, string> = { [fieldKey.plusOneName]: 'Guest name', [fieldKey.plusOneMeal]: 'Guest meal', [fieldKey.songTitle]: 'Song', [fieldKey.message]: 'Message' };
    invitation.members.forEach((m) => {
      l[fieldKey.attending(m.guestId)] = m.firstName;
      l[fieldKey.meal(m.guestId)] = `${m.firstName}’s meal`;
      l[fieldKey.dietary(m.guestId)] = `${m.firstName}’s dietary notes`;
    });
    return l;
  }, [invitation.members]);

  // Move focus to the step heading on every step change (not on first mount).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
    headingRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [step]);

  const seatsUsed = seatsRequested(draft);
  // Menu options come from the dashboard (Meals → Menu options): only active
  // ones, in the couple's order, plus a choice this household already made.
  const meals = mealsOfferedTo(w.meals, invitation.rsvp);
  const mealOptionsFor = (ageGroup: 'adult' | 'child') =>
    meals.filter((m) => ageGroup === 'child' || !m.childrenOnly).map((m) => ({ value: m.id, label: m.description ? `${m.label} — ${m.description}` : m.label }));

  const validateStep = (s: Step) => {
    if (s === 'attendance') return validateAttendance(draft);
    if (s === 'details') return validateDetails(draft, invitation, meals, w.rsvp);
    if (s === 'extras') return validateExtras(draft, w.rsvp);
    return validateDraft(draft, invitation, meals, w.rsvp);
  };

  const next = () => {
    const e = validateStep(step);
    setErrors(e);
    if (Object.keys(e).length) return;
    const nextStep = steps[stepIndex + 1];
    if (nextStep) setStep(nextStep);
  };

  const back = () => {
    setErrors({});
    const prev = steps[stepIndex - 1];
    if (prev) setStep(prev);
  };

  const submit = async () => {
    if (submitting) return;
    const e = validateDraft(draft, invitation, meals, w.rsvp);
    if (!confirmed) e.confirm = 'Please confirm your response before sending.';
    setErrors(e);
    if (Object.keys(e).length) return;
    setSubmitting(true);
    setSubmitError(null);
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `rsvp-${crypto.randomUUID()}`
          : `rsvp-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    }
    try {
      const submission = {
        ...draftToSubmission(draft),
        expectedRevision: invitation.rsvp?.revision ?? 0,
        idempotencyKey: idempotencyKeyRef.current,
      };
      const result = await rsvpService.submitRsvp(token, submission);
      idempotencyKeyRef.current = null;
      onSubmitted(result);
    } catch (err) {
      setSubmitError(err);
      if (isServiceError(err) && err.code === 'VALIDATION') {
        idempotencyKeyRef.current = null;
        setErrors(err.fieldErrors);
        const firstKey = Object.keys(err.fieldErrors)[0] ?? '';
        setStep(firstKey.includes('attending') ? 'attendance' : firstKey.startsWith('song') || firstKey === 'message' ? 'extras' : 'details');
      } else if (isServiceError(err) && err.code === 'CONFLICT') {
        idempotencyKeyRef.current = null;
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={styles.flow}>
      <ol className={styles.steps} aria-label="RSVP progress">
        {steps.map((s, i) => (
          <li key={s} aria-current={s === step ? 'step' : undefined} data-done={i < stepIndex || undefined}>
            <span className={styles.stepNum} aria-hidden="true">
              {i < stepIndex ? <Icon name="check" size={14} strokeWidth={2.2} /> : i + 1}
            </span>
            <span className={styles.stepLabel}>{STEP_LABELS[s]}</span>
            <span className="visually-hidden">{i < stepIndex ? ' (completed)' : s === step ? ' (current step)' : ''}</span>
          </li>
        ))}
      </ol>

      <form
        className={styles.form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 'review') void submit();
          else next();
        }}
      >
        <ErrorSummary errors={errors} labels={{ ...labels, confirm: 'Confirmation' }} />

        {step === 'attendance' && (
          <section aria-labelledby="step-title" className={styles.step}>
            <h2 id="step-title" ref={headingRef} tabIndex={-1} className={styles.stepTitle}>
              Who can join us?
            </h2>
            <p className={styles.stepIntro}>
              Your invitation includes {invitation.household.seatsAllocated} {invitation.household.seatsAllocated === 1 ? 'seat' : 'seats'}. Please reply for each guest.
            </p>
            {draft.guests.map((g) => {
              const m = invitation.members.find((x) => x.guestId === g.guestId)!;
              return (
                <div key={g.guestId} id={`field-${fieldKey.attending(g.guestId)}`} className={styles.guestBlock}>
                  <ChoiceGroup
                    legend={
                      <>
                        {m.firstName} {m.lastName}
                        {m.ageGroup === 'child' && <span className={styles.tag}>Child</span>}
                      </>
                    }
                    name={`attending-${g.guestId}`}
                    value={g.attending === null ? null : g.attending ? 'yes' : 'no'}
                    onChange={(v) => updateGuest(g.guestId, { attending: v === 'yes' })}
                    options={[
                      { value: 'yes', label: 'Joyfully accepts' },
                      { value: 'no', label: 'Regretfully declines' },
                    ]}
                    error={errors[fieldKey.attending(g.guestId)]}
                  />
                </div>
              );
            })}
          </section>
        )}

        {step === 'details' && (
          <section aria-labelledby="step-title" className={styles.step}>
            <h2 id="step-title" ref={headingRef} tabIndex={-1} className={styles.stepTitle}>
              Dinner &amp; dietary needs
            </h2>
            <p className={styles.stepIntro}>Choose a main course for each guest who is attending. Tell us about allergies so the kitchen can take care of you.</p>
            {draft.guests
              .filter((g) => g.attending)
              .map((g) => {
                const m = invitation.members.find((x) => x.guestId === g.guestId)!;
                const guestMealOpts = mealOptionsFor(m.ageGroup);
                return (
                  <fieldset key={g.guestId} className={styles.guestBlock}>
                    <legend className={styles.guestName}>{memberName(g.guestId)}</legend>
                    {guestMealOpts.length > 0 && (
                      <div id={`field-${fieldKey.meal(g.guestId)}`}>
                        <SelectField
                          label="Meal"
                          placeholder="Choose a meal…"
                          options={guestMealOpts}
                          value={g.mealOptionId}
                          onChange={(e) => updateGuest(g.guestId, { mealOptionId: e.target.value })}
                          error={errors[fieldKey.meal(g.guestId)]}
                          required
                        />
                      </div>
                    )}
                    <div id={`field-${fieldKey.dietary(g.guestId)}`}>
                      <TextField
                        label="Dietary restrictions or allergies"
                        optional
                        placeholder="e.g. coeliac, nut allergy"
                        value={g.dietaryRestrictions}
                        onChange={(e) => updateGuest(g.guestId, { dietaryRestrictions: e.target.value })}
                        maxLength={w.rsvp.limits.dietary + 40}
                        error={errors[fieldKey.dietary(g.guestId)]}
                      />
                    </div>
                  </fieldset>
                );
              })}

            {invitation.household.plusOneAllowed && anyAttending && (
              <div className={styles.plusOne}>
                <ChoiceGroup
                  legend="Will you bring a guest?"
                  hint="Your invitation includes one additional guest of your choosing."
                  name="plus-one"
                  value={draft.bringingPlusOne ? 'yes' : 'no'}
                  onChange={(v) => update({ bringingPlusOne: v === 'yes' })}
                  options={[
                    { value: 'yes', label: 'Yes, I’ll bring a guest' },
                    { value: 'no', label: 'No, just me' },
                  ]}
                />
                {draft.bringingPlusOne && (
                  <fieldset className={styles.guestBlock}>
                    <legend className={styles.guestName}>Your guest</legend>
                    <div id={`field-${fieldKey.plusOneName}`}>
                      <TextField
                        label="Full name"
                        hint="First and last name, as it should appear on the place card."
                        autoComplete="off"
                        value={draft.plusOne.fullName}
                        onChange={(e) => updatePlusOne({ fullName: e.target.value })}
                        maxLength={w.rsvp.limits.plusOneName}
                        error={errors[fieldKey.plusOneName]}
                        required
                      />
                    </div>
                    {mealOptionsFor('adult').length > 0 && (
                      <div id={`field-${fieldKey.plusOneMeal}`}>
                        <SelectField
                          label="Meal"
                          placeholder="Choose a meal…"
                          options={mealOptionsFor('adult')}
                          value={draft.plusOne.mealOptionId}
                          onChange={(e) => updatePlusOne({ mealOptionId: e.target.value })}
                          error={errors[fieldKey.plusOneMeal]}
                          required
                        />
                      </div>
                    )}
                    <div id={`field-${fieldKey.plusOneDietary}`}>
                      <TextField
                        label="Dietary restrictions or allergies"
                        optional
                        value={draft.plusOne.dietaryRestrictions}
                        onChange={(e) => updatePlusOne({ dietaryRestrictions: e.target.value })}
                        maxLength={w.rsvp.limits.dietary + 40}
                        error={errors[fieldKey.plusOneDietary]}
                      />
                    </div>
                  </fieldset>
                )}
              </div>
            )}
            <p className={styles.seatMeter} aria-live="polite">
              <Icon name="users" size={16} /> {seatsUsed} of {invitation.household.seatsAllocated} seats
            </p>
          </section>
        )}

        {step === 'extras' && (
          <section aria-labelledby="step-title" className={styles.step}>
            <h2 id="step-title" ref={headingRef} tabIndex={-1} className={styles.stepTitle}>
              {anyAttending ? 'A song & a note' : 'Leave us a note'}
            </h2>
            <p className={styles.stepIntro}>{anyAttending ? 'Both are optional — but the dance floor thanks you.' : 'We’ll miss you. You’re welcome to leave a message for us.'}</p>
            {anyAttending && (
              <div className={styles.songRow}>
                <div id={`field-${fieldKey.songTitle}`}>
                  <TextField label="Song request" optional placeholder="Song title" value={draft.songTitle} onChange={(e) => update({ songTitle: e.target.value })} error={errors[fieldKey.songTitle]} />
                </div>
                <div id={`field-${fieldKey.songArtist}`}>
                  <TextField label="Artist" optional placeholder="Artist" value={draft.songArtist} onChange={(e) => update({ songArtist: e.target.value })} error={errors[fieldKey.songArtist]} />
                </div>
              </div>
            )}
            <div id={`field-${fieldKey.message}`}>
              <TextArea
                label={`A message for ${coupleNames(w.couple)}`}
                optional
                limit={w.rsvp.limits.message}
                value={draft.message}
                onChange={(e) => update({ message: e.target.value })}
                error={errors[fieldKey.message]}
                rows={5}
              />
            </div>
          </section>
        )}

        {step === 'review' && (
          <section aria-labelledby="step-title" className={styles.step}>
            <h2 id="step-title" ref={headingRef} tabIndex={-1} className={styles.stepTitle}>
              Review your reply
            </h2>
            <p className={styles.stepIntro}>Please check everything before sending.</p>
            <RsvpSummary invitation={invitation} rsvp={{ ...draftToSubmission(draft) }} onEditStep={(s) => setStep(s)} />
            <div id="field-confirm" className={styles.confirm}>
              <Checkbox
                label="I confirm these details are correct."
                description={invitation.canEdit ? 'You can still make changes until the RSVP deadline.' : undefined}
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
            </div>
            {submitError != null && !(isServiceError(submitError) && submitError.code === 'VALIDATION') ? (
              <div className={styles.submitError} role="alert">
                <Icon name="alert" size={20} />
                <div>
                  <p>
                    <strong>Your RSVP wasn’t sent.</strong> {errorMessage(submitError)}
                  </p>
                  <p>Nothing was lost — your answers are still here.</p>
                  {isServiceError(submitError) && submitError.code === 'CONFLICT' && onReloadLatest && (
                    <div style={{ marginTop: '0.65rem' }}>
                      <Button type="button" variant="secondary" size="sm" onClick={onReloadLatest}>
                        Reload latest response
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </section>
        )}

        <div className={styles.nav}>
          {stepIndex > 0 ? (
            <Button variant="ghost" icon="arrowLeft" onClick={back} disabled={submitting}>
              Back
            </Button>
          ) : onCancel ? (
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          ) : (
            <span />
          )}
          {step === 'review' ? (
            <Button type="submit" size="lg" loading={submitting} icon={submitting ? undefined : 'send'}>
              {submitting ? 'Sending…' : submitError ? 'Try again' : 'Confirm RSVP'}
            </Button>
          ) : (
            <Button type="submit" iconAfter="arrowRight">
              Continue
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
