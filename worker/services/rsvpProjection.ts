/**
 * Pure server-side projection helper that converts normalized PostgreSQL rows
 * (`rsvps`, `guests`, `meal_selections`, `song_requests`, `guest_messages`) into
 * canonical per-household `RsvpView` records.
 *
 * Shared cleanly across `rsvpService.ts` and `invitationService.ts` without
 * circular module dependencies.
 */

export interface RsvpGuestResponseView {
  readonly guestId: string;
  readonly attending: boolean;
  readonly mealOptionId?: string;
  readonly dietaryRestrictions?: string;
}

export interface RsvpPlusOneView {
  readonly guestId?: string;
  readonly fullName: string;
  readonly mealOptionId?: string;
  readonly dietaryRestrictions?: string;
}

export interface RsvpView {
  readonly id: string;
  readonly invitationId: string;
  readonly householdId: string;
  readonly eventId?: string;
  readonly responses: RsvpGuestResponseView[];
  readonly plusOne: RsvpPlusOneView | null;
  readonly song: { readonly title: string; readonly artist: string } | null;
  readonly message: string;
  readonly submittedAt: string;
  readonly updatedAt: string;
  readonly revision: number;
  readonly source?: 'guest' | 'team' | 'system';
}

export function buildHouseholdRsvpMap(params: {
  rsvps: Array<{
    id: string;
    household_id: string;
    invitation_id: string;
    event_id: string;
    guest_id: string;
    status: string;
    dietary_restrictions: string | null;
    revision: number;
    submitted_at: string;
    updated_at: string;
    updated_by_actor: string;
  }>;
  guests: Array<{
    id: string;
    household_id: string;
    first_name: string;
    last_name: string;
    is_primary: boolean;
    plus_one_of: string | null;
    archived_at: string | null;
    created_at: string;
  }>;
  mealSelections: Array<{
    rsvp_id: string;
    guest_id: string;
    meal_option_id: string;
  }>;
  songRequests: Array<{
    household_id: string;
    title: string;
    artist: string;
  }>;
  guestMessages: Array<{
    household_id: string;
    body: string;
  }>;
  eventIdFilter?: string;
}): Map<string, RsvpView> {
  const activeGuestById = new Map<string, (typeof params.guests)[number]>();
  for (const g of params.guests) {
    if (g.archived_at === null) {
      activeGuestById.set(g.id, g);
    }
  }

  const mealByRsvpId = new Map<string, string>();
  for (const ms of params.mealSelections) {
    mealByRsvpId.set(ms.rsvp_id, ms.meal_option_id);
  }

  const songByHh = new Map<string, { title: string; artist: string }>();
  for (const sr of params.songRequests) {
    songByHh.set(sr.household_id, { title: sr.title, artist: sr.artist });
  }

  const msgByHh = new Map<string, string>();
  for (const gm of params.guestMessages) {
    msgByHh.set(gm.household_id, gm.body);
  }

  const rowsByHh = new Map<string, typeof params.rsvps>();
  for (const r of params.rsvps) {
    if (params.eventIdFilter && r.event_id !== params.eventIdFilter) continue;
    if (r.status !== 'attending' && r.status !== 'declined') continue;
    if (!activeGuestById.has(r.guest_id)) continue;
    const arr = rowsByHh.get(r.household_id) ?? [];
    arr.push(r);
    rowsByHh.set(r.household_id, arr);
  }

  const result = new Map<string, RsvpView>();

  for (const [householdId, hhRsvps] of rowsByHh.entries()) {
    if (hhRsvps.length === 0) continue;

    const perGuest = new Map<string, (typeof hhRsvps)[number]>();
    for (const r of hhRsvps) {
      const prev = perGuest.get(r.guest_id);
      if (!prev || (prev.status !== 'attending' && r.status === 'attending') || r.updated_at > prev.updated_at) {
        perGuest.set(r.guest_id, r);
      }
    }

    const memberEntries: Array<{ guest: (typeof params.guests)[number]; rsvp: (typeof hhRsvps)[number] }> = [];
    let plusOneView: RsvpPlusOneView | null = null;

    let firstId = hhRsvps[0]!.id;
    let latestInvId = hhRsvps[0]!.invitation_id;
    let primaryEventId = hhRsvps[0]!.event_id;
    let minSubmittedAt = hhRsvps[0]!.submitted_at;
    let maxUpdatedAt = hhRsvps[0]!.updated_at;
    let maxRevision = hhRsvps[0]!.revision;
    let latestSource = hhRsvps[0]!.updated_by_actor as 'guest' | 'team' | 'system';

    for (const r of hhRsvps) {
      if (r.submitted_at < minSubmittedAt) minSubmittedAt = r.submitted_at;
      if (r.updated_at >= maxUpdatedAt) {
        maxUpdatedAt = r.updated_at;
        latestInvId = r.invitation_id;
        primaryEventId = r.event_id;
        latestSource = r.updated_by_actor as 'guest' | 'team' | 'system';
      }
      if (r.revision > maxRevision) maxRevision = r.revision;
    }

    for (const [guestId, r] of perGuest.entries()) {
      const g = activeGuestById.get(guestId);
      if (!g) continue;
      if (g.plus_one_of) {
        if (r.status === 'attending') {
          const mealOptionId = mealByRsvpId.get(r.id);
          plusOneView = {
            guestId: g.id,
            fullName: `${g.first_name} ${g.last_name}`.trim(),
            ...(mealOptionId ? { mealOptionId } : {}),
            ...(r.dietary_restrictions ? { dietaryRestrictions: r.dietary_restrictions } : {}),
          };
        }
      } else {
        memberEntries.push({ guest: g, rsvp: r });
      }
    }

    memberEntries.sort((a, b) => {
      if (a.guest.is_primary !== b.guest.is_primary) return a.guest.is_primary ? -1 : 1;
      return a.guest.created_at.localeCompare(b.guest.created_at);
    });

    if (memberEntries.length > 0) {
      firstId = memberEntries[0]!.rsvp.id;
    }

    const responses: RsvpGuestResponseView[] = memberEntries.map(({ guest, rsvp }) => {
      const attending = rsvp.status === 'attending';
      const mealOptionId = attending ? mealByRsvpId.get(rsvp.id) : undefined;
      return {
        guestId: guest.id,
        attending,
        ...(mealOptionId ? { mealOptionId } : {}),
        ...(attending && rsvp.dietary_restrictions ? { dietaryRestrictions: rsvp.dietary_restrictions } : {}),
      };
    });

    result.set(householdId, {
      id: firstId,
      invitationId: latestInvId,
      householdId,
      eventId: primaryEventId,
      responses,
      plusOne: plusOneView,
      song: songByHh.get(householdId) ?? null,
      message: msgByHh.get(householdId) ?? '',
      submittedAt: minSubmittedAt,
      updatedAt: maxUpdatedAt,
      revision: maxRevision,
      source: latestSource,
    });
  }

  return result;
}
