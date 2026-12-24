import { useCallback, useState } from 'react';
import type { RsvpDraft } from '@/domain/rsvpValidation';
import type { InvitationContext } from '@/types';

/** Initial draft: blank for a new reply, pre-filled when editing an existing RSVP. */
export function createDraft(ctx: InvitationContext): RsvpDraft {
  const existing = ctx.rsvp;
  return {
    guests: ctx.members.map((m) => {
      const r = existing?.responses.find((x) => x.guestId === m.guestId);
      return {
        guestId: m.guestId,
        attending: r ? r.attending : null,
        mealOptionId: r?.mealOptionId ?? '',
        dietaryRestrictions: r?.dietaryRestrictions ?? '',
      };
    }),
    bringingPlusOne: !!existing?.plusOne,
    plusOne: {
      fullName: existing?.plusOne?.fullName ?? '',
      mealOptionId: existing?.plusOne?.mealOptionId ?? '',
      dietaryRestrictions: existing?.plusOne?.dietaryRestrictions ?? '',
    },
    songTitle: existing?.song?.title ?? '',
    songArtist: existing?.song?.artist ?? '',
    message: existing?.message ?? '',
  };
}

export function useRsvpDraft(ctx: InvitationContext) {
  const [draft, setDraft] = useState<RsvpDraft>(() => createDraft(ctx));

  const updateGuest = useCallback((guestId: string, patch: Partial<RsvpDraft['guests'][number]>) => {
    setDraft((d) => ({ ...d, guests: d.guests.map((g) => (g.guestId === guestId ? { ...g, ...patch } : g)) }));
  }, []);

  const update = useCallback((patch: Partial<RsvpDraft>) => setDraft((d) => ({ ...d, ...patch })), []);

  const updatePlusOne = useCallback((patch: Partial<RsvpDraft['plusOne']>) => setDraft((d) => ({ ...d, plusOne: { ...d.plusOne, ...patch } })), []);

  const reset = useCallback(() => setDraft(createDraft(ctx)), [ctx]);

  return { draft, updateGuest, update, updatePlusOne, reset };
}
