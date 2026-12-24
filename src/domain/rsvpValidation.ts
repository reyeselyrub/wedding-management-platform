import type { InvitationContext, MealOption, RsvpPolicy, RsvpSubmission } from '@/types';

/**
 * RSVP validation rules — shared by the RSVP form (instant feedback) and the
 * mock service (which re-validates as a server would).
 *
 * Phase 2: the backend MUST run equivalent validation. Frontend state is never
 * authoritative; this module documents the contract the server enforces.
 */
export type RsvpFieldErrors = Record<string, string>;

export interface RsvpDraftGuest {
  guestId: string;
  attending: boolean | null;
  mealOptionId: string;
  dietaryRestrictions: string;
}

export interface RsvpDraft {
  guests: RsvpDraftGuest[];
  bringingPlusOne: boolean;
  plusOne: { fullName: string; mealOptionId: string; dietaryRestrictions: string };
  songTitle: string;
  songArtist: string;
  message: string;
}

const NAME_PATTERN = /^[\p{L}][\p{L}\p{M}'’.\- ]*[\p{L}.]$/u;

export const fieldKey = {
  attending: (guestId: string) => `guest.${guestId}.attending`,
  meal: (guestId: string) => `guest.${guestId}.meal`,
  dietary: (guestId: string) => `guest.${guestId}.dietary`,
  plusOneName: 'plusOne.fullName',
  plusOneMeal: 'plusOne.meal',
  plusOneDietary: 'plusOne.dietary',
  songTitle: 'song.title',
  songArtist: 'song.artist',
  message: 'message',
} as const;

export function validatePlusOneName(name: string, maxLength: number): string | null {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (!trimmed) return "Please enter your guest's full name.";
  if (trimmed.length > maxLength) return `Please keep the name under ${maxLength} characters.`;
  if (trimmed.split(' ').length < 2) return 'Please enter both a first and last name.';
  if (!NAME_PATTERN.test(trimmed)) return 'Names may only contain letters, spaces, hyphens and apostrophes.';
  return null;
}

/** Step 1 — attendance for each invited member. */
export function validateAttendance(draft: RsvpDraft): RsvpFieldErrors {
  const errors: RsvpFieldErrors = {};
  for (const g of draft.guests) {
    if (g.attending === null) errors[fieldKey.attending(g.guestId)] = 'Please let us know whether this guest can attend.';
  }
  return errors;
}

/** Step 2 — meals, dietary notes and plus-one details. */
export function validateDetails(
  draft: RsvpDraft,
  ctx: Pick<InvitationContext, 'members' | 'household'>,
  meals: MealOption[],
  policy: RsvpPolicy,
): RsvpFieldErrors {
  const errors: RsvpFieldErrors = {};
  const mealIds = new Set(meals.map((m) => m.id));
  const hasAdultMeals = meals.some((m) => !m.childrenOnly);
  for (const g of draft.guests) {
    if (!g.attending) continue;
    const member = ctx.members.find((m) => m.guestId === g.guestId);
    const eligibleMeals = meals.filter((m) => member?.ageGroup === 'child' || !m.childrenOnly);
    const meal = meals.find((m) => m.id === g.mealOptionId);
    if (eligibleMeals.length > 0 && (!g.mealOptionId || !mealIds.has(g.mealOptionId))) {
      errors[fieldKey.meal(g.guestId)] = 'Please choose a meal.';
    } else if (g.mealOptionId && !mealIds.has(g.mealOptionId)) {
      errors[fieldKey.meal(g.guestId)] = 'Please choose a meal.';
    } else if (meal?.childrenOnly && member?.ageGroup !== 'child') {
      errors[fieldKey.meal(g.guestId)] = "The children's menu is for younger guests.";
    }
    if (g.dietaryRestrictions.length > policy.limits.dietary)
      errors[fieldKey.dietary(g.guestId)] = `Please keep this under ${policy.limits.dietary} characters.`;
  }
  if (draft.bringingPlusOne) {
    if (!ctx.household.plusOneAllowed) errors[fieldKey.plusOneName] = 'This invitation does not include a plus-one.';
    else {
      const nameError = validatePlusOneName(draft.plusOne.fullName, policy.limits.plusOneName);
      if (nameError) errors[fieldKey.plusOneName] = nameError;
      const meal = meals.find((m) => m.id === draft.plusOne.mealOptionId);
      if (hasAdultMeals && !meal) errors[fieldKey.plusOneMeal] = 'Please choose a meal for your guest.';
      else if (draft.plusOne.mealOptionId && !meal) errors[fieldKey.plusOneMeal] = 'Please choose a meal for your guest.';
      else if (meal?.childrenOnly) errors[fieldKey.plusOneMeal] = "The children's menu is for younger guests.";
      if (draft.plusOne.dietaryRestrictions.length > policy.limits.dietary)
        errors[fieldKey.plusOneDietary] = `Please keep this under ${policy.limits.dietary} characters.`;
    }
  }
  return errors;
}

/** Step 3 — optional extras. */
export function validateExtras(draft: RsvpDraft, policy: RsvpPolicy): RsvpFieldErrors {
  const errors: RsvpFieldErrors = {};
  const title = draft.songTitle.trim();
  const artist = draft.songArtist.trim();
  if (title.length > policy.limits.song) errors[fieldKey.songTitle] = `Please keep the song title under ${policy.limits.song} characters.`;
  if (artist.length > policy.limits.artist) errors[fieldKey.songArtist] = `Please keep the artist under ${policy.limits.artist} characters.`;
  if (artist && !title) errors[fieldKey.songTitle] = 'Add the song title too, so the band can find it.';
  if (draft.message.length > policy.limits.message) errors[fieldKey.message] = `Please keep your message under ${policy.limits.message} characters.`;
  return errors;
}

/** Seats used = attending invited members + plus-one. Never more than allocated. */
export function seatsRequested(draft: RsvpDraft): number {
  return draft.guests.filter((g) => g.attending).length + (draft.bringingPlusOne ? 1 : 0);
}

export function validateDraft(
  draft: RsvpDraft,
  ctx: Pick<InvitationContext, 'members' | 'household'>,
  meals: MealOption[],
  policy: RsvpPolicy,
): RsvpFieldErrors {
  const errors = { ...validateAttendance(draft), ...validateDetails(draft, ctx, meals, policy), ...validateExtras(draft, policy) };
  if (seatsRequested(draft) > ctx.household.seatsAllocated) errors.form = `This invitation includes ${ctx.household.seatsAllocated} seats.`;
  if (draft.bringingPlusOne && !draft.guests.some((g) => g.attending))
    errors[fieldKey.plusOneName] = 'A plus-one can join when at least one invited guest is attending.';
  return errors;
}

/** Normalise a valid draft into the API submission shape. */
export function draftToSubmission(draft: RsvpDraft): RsvpSubmission {
  const anyAttending = draft.guests.some((g) => g.attending);
  return {
    responses: draft.guests.map((g) => ({
      guestId: g.guestId,
      attending: !!g.attending,
      ...(g.attending
        ? {
            ...(g.mealOptionId ? { mealOptionId: g.mealOptionId } : {}),
            dietaryRestrictions: g.dietaryRestrictions.trim() || undefined,
          }
        : {}),
    })),
    plusOne:
      draft.bringingPlusOne && anyAttending
        ? {
            fullName: draft.plusOne.fullName.trim().replace(/\s+/g, ' '),
            ...(draft.plusOne.mealOptionId ? { mealOptionId: draft.plusOne.mealOptionId } : {}),
            dietaryRestrictions: draft.plusOne.dietaryRestrictions.trim() || undefined,
          }
        : null,
    song: draft.songTitle.trim() ? { title: draft.songTitle.trim(), artist: draft.songArtist.trim() } : null,
    message: draft.message.trim(),
    confirmed: true,
  };
}

/** Validate a submission exactly as the server would receive it. Used by the mock service. */
export function validateSubmission(
  submission: RsvpSubmission,
  ctx: Pick<InvitationContext, 'members' | 'household'>,
  meals: MealOption[],
  policy: RsvpPolicy,
): RsvpFieldErrors {
  const errors: RsvpFieldErrors = {};
  if (submission.confirmed !== true) errors.form = 'The response must be explicitly confirmed.';
  const memberIds = new Set(ctx.members.map((m) => m.guestId));
  const seen = new Set<string>();
  for (const r of submission.responses) {
    if (!memberIds.has(r.guestId) || seen.has(r.guestId)) errors.form = 'The response includes a guest who is not on this invitation.';
    seen.add(r.guestId);
  }
  if (seen.size !== memberIds.size) errors.form = 'Please respond for every guest on the invitation.';
  const draft: RsvpDraft = {
    guests: submission.responses.map((r) => ({
      guestId: r.guestId,
      attending: r.attending,
      mealOptionId: r.mealOptionId ?? '',
      dietaryRestrictions: r.dietaryRestrictions ?? '',
    })),
    bringingPlusOne: !!submission.plusOne,
    plusOne: {
      fullName: submission.plusOne?.fullName ?? '',
      mealOptionId: submission.plusOne?.mealOptionId ?? '',
      dietaryRestrictions: submission.plusOne?.dietaryRestrictions ?? '',
    },
    songTitle: submission.song?.title ?? '',
    songArtist: submission.song?.artist ?? '',
    message: submission.message,
  };
  return { ...errors, ...validateDraft(draft, ctx, meals, policy) };
}
