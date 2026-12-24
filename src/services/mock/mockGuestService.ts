import { isMealActive, mealsOfferedTo } from '@/domain/meals';
import type { Guest, GuestRow, GuestRsvpStatus, Household, RSVP } from '@/types';
import { clock } from '@/utils/clock';
import { createId, createInvitationToken } from '@/utils/ids';
import type {
  CreateGuestsRequest,
  CreateGuestsResult,
  CreateHouseholdInput,
  GuestResponseUpdate,
  GuestService,
  GuestUpdate,
  ImportGuestRow,
  ImportResult,
  MoveGuestHouseholdInput,
  MoveGuestHouseholdResult,
  NewGuestInput,
  UpdateHouseholdInput,
} from '../contracts';
import { ServiceError } from '../errors';
import { getDb, mutate } from './db';
import { clone, simulateRequest } from './network';
import { buildGuestRows, primaryInvitation, rsvpForHousehold } from './queries';
import type { MockDatabase } from './schema';
import { actorFromSession, requireSession } from './session';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const norm = (v?: string) => (v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Existing, non-archived guests that look like the same person (same full name, or same email). */
export function findDuplicateGuests(db: MockDatabase, g: Pick<NewGuestInput, 'firstName' | 'lastName' | 'email'>): Guest[] {
  const name = `${norm(g.firstName)} ${norm(g.lastName)}`;
  const email = norm(g.email);
  return db.guests.filter((x) => !x.archived && (`${norm(x.firstName)} ${norm(x.lastName)}` === name || (!!email && norm(x.email) === email)));
}

/** Validates one new guest the way the server would. Keys are prefixed `guest.<i>.`. */
function validateNewGuest(db: MockDatabase, g: NewGuestInput, i: number, errors: Record<string, string>) {
  const k = (f: string) => `guest.${i}.${f}`;
  if (!g.firstName.trim()) errors[k('firstName')] = 'First name is required.';
  if (!g.lastName.trim()) errors[k('lastName')] = 'Last name is required.';
  if (g.email?.trim() && !EMAIL.test(g.email.trim())) errors[k('email')] = 'Enter a valid email address.';
  if (g.notes && g.notes.length > 500) errors[k('notes')] = 'Notes must be under 500 characters.';
  if (g.dietaryRestrictions && g.dietaryRestrictions.length > db.wedding.rsvp.limits.dietary)
    errors[k('dietary')] = `Keep this under ${db.wedding.rsvp.limits.dietary} characters.`;
  if (g.rsvpStatus === 'attending' && g.mealOptionId) {
    const meal = db.wedding.meals.find((m) => m.id === g.mealOptionId);
    if (!meal || !isMealActive(meal)) errors[k('meal')] = 'Choose one of the current menu options.';
    else if (meal.childrenOnly && g.ageGroup !== 'child') errors[k('meal')] = 'This option is for children only.';
  }
}

/**
 * Apply one guest's status / meal / dietary note to the household RSVP,
 * creating or removing the RSVP record as needed, and keep the invitation
 * status in step, exactly as a guest-submitted RSVP would.
 */
function applyResponse(db: MockDatabase, guest: Guest, status: GuestRsvpStatus, meal: string | undefined, dietary: string | undefined, now: string) {
  const inv = primaryInvitation(db, guest.householdId);
  let rsvp = rsvpForHousehold(db, guest.householdId);
  if (guest.plusOneOf) {
    // Plus-ones live on rsvp.plusOne; only their meal and dietary note are editable here.
    if (rsvp?.plusOne?.guestId === guest.id) {
      if (meal) rsvp.plusOne.mealOptionId = meal;
      else delete rsvp.plusOne.mealOptionId;
      rsvp.plusOne.dietaryRestrictions = dietary || undefined;
      rsvp.updatedAt = now;
      rsvp.revision += 1;
    }
    return;
  }
  if (status === 'pending') {
    if (!rsvp) return;
    rsvp.responses = rsvp.responses.filter((r) => r.guestId !== guest.id);
  } else {
    if (!rsvp) {
      if (!inv) throw new ServiceError('NOT_FOUND', 'This guest has no invitation.');
      rsvp = { id: createId('rsvp'), invitationId: inv.id, householdId: guest.householdId, responses: [], plusOne: null, song: null, message: '', submittedAt: now, updatedAt: now, revision: 0 } satisfies RSVP;
      db.rsvps.push(rsvp);
    }
    const response = { guestId: guest.id, attending: status === 'attending', ...(status === 'attending' ? { mealOptionId: meal || undefined, dietaryRestrictions: dietary || undefined } : {}) };
    const at = rsvp.responses.findIndex((r) => r.guestId === guest.id);
    if (at >= 0) rsvp.responses[at] = response;
    else rsvp.responses.push(response);
  }
  rsvp.updatedAt = now;
  rsvp.revision += 1;
  if (status === 'declined') db.seats = db.seats.filter((s) => s.guestId !== guest.id);
  // Nothing left on the RSVP → the household is back to "awaiting reply".
  if (!rsvp.responses.length && !rsvp.plusOne && !rsvp.song && !rsvp.message) {
    db.rsvps = db.rsvps.filter((r) => r.id !== rsvp!.id);
    if (inv && (inv.status === 'rsvp_complete' || inv.status === 'declined')) inv.status = inv.openedAt ? 'opened' : inv.sentAt ? 'sent' : 'not_sent';
    return;
  }
  if (inv) {
    const attending = rsvp.responses.filter((r) => r.attending).length + (rsvp.plusOne ? 1 : 0);
    if (inv.status !== 'delivery_failed' || rsvp.responses.length) inv.status = attending > 0 ? 'rsvp_complete' : 'declined';
  }
}

export const mockGuestService: GuestService = {
  async listGuestRows(): Promise<GuestRow[]> {
    await simulateRequest();
    requireSession();
    return clone(buildGuestRows(getDb(), true));
  },

  async listHouseholds(): Promise<Household[]> {
    await simulateRequest();
    requireSession();
    const db = getDb();
    return clone(
      db.households.map((h) => {
        const active = db.guests.filter((g) => g.householdId === h.id && !g.archived);
        const primary = active.find((g) => g.isPrimary) ?? active[0] ?? null;
        return {
          ...h,
          activeGuestCount: active.length,
          primaryGuestId: primary?.id ?? null,
        };
      }),
    );
  },

  async createHousehold(input: CreateHouseholdInput): Promise<Household> {
    await simulateRequest();
    const session = requireSession('guests.manage');
    const name = input.name.trim();
    if (!name) throw new ServiceError('VALIDATION', 'Household name is required.', { name: 'Household name is required.' });
    const db = getDb();
    if (db.households.some((h) => norm(h.name) === norm(name))) {
      throw new ServiceError('CONFLICT', 'A household with this name already exists.', { name: 'A household with this name already exists.' });
    }
    return mutate((d) => {
      const household: Household = {
        id: createId('hh'),
        name,
        salutation: input.salutation?.trim() || name,
        seatsAllocated: input.plusOneAllowed ? 2 : 1,
        plusOneAllowed: !!input.plusOneAllowed,
        tags: [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))],
        activeGuestCount: 0,
        primaryGuestId: null,
      };
      d.households.push(household);
      d.invitations.push({ id: createId('inv'), householdId: household.id, token: createInvitationToken(), status: 'not_sent', expiresAt: d.wedding.reception.end });
      d.audit.push({
        id: createId('evt'),
        type: 'household.created',
        at: new Date(clock.now()).toISOString(),
        actor: actorFromSession(session),
        householdId: household.id,
        summary: `Created household ${household.name}`,
      });
      return clone(household);
    });
  },

  async updateHousehold(householdId: string, input: UpdateHouseholdInput): Promise<Household> {
    await simulateRequest();
    const session = requireSession('guests.manage');
    return mutate((d) => {
      const h = d.households.find((x) => x.id === householdId);
      if (!h) throw new ServiceError('NOT_FOUND', 'Household not found.');
      if (input.name !== undefined) {
        const nextName = input.name.trim();
        if (!nextName) throw new ServiceError('VALIDATION', 'Household name is required.', { name: 'Household name is required.' });
        if (d.households.some((x) => x.id !== householdId && norm(x.name) === norm(nextName))) {
          throw new ServiceError('CONFLICT', 'A household with this name already exists.', { name: 'A household with this name already exists.' });
        }
        h.name = nextName;
      }
      if (input.salutation !== undefined && input.salutation.trim()) h.salutation = input.salutation.trim();
      if (input.tags !== undefined) h.tags = [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))];
      if (input.plusOneAllowed !== undefined && h.plusOneAllowed !== input.plusOneAllowed) {
        const rsvp = d.rsvps.find((r) => r.householdId === householdId);
        if (!input.plusOneAllowed && rsvp?.plusOne) {
          throw new ServiceError('CONFLICT', `${rsvp.plusOne.fullName} is already confirmed as a plus-one.`);
        }
        h.plusOneAllowed = input.plusOneAllowed;
        const activeMembers = d.guests.filter((g) => g.householdId === householdId && !g.archived && !g.plusOneOf).length;
        h.seatsAllocated = Math.max(1, activeMembers + (h.plusOneAllowed ? 1 : 0));
      }
      if (input.primaryGuestId) {
        const target = d.guests.find((g) => g.id === input.primaryGuestId && g.householdId === householdId && !g.archived && !g.plusOneOf);
        if (!target) throw new ServiceError('VALIDATION', 'Primary contact must be an active member of this household.');
        d.guests.filter((g) => g.householdId === householdId).forEach((g) => {
          g.isPrimary = g.id === target.id;
        });
      }
      d.audit.push({
        id: createId('evt'),
        type: 'household.updated',
        at: new Date(clock.now()).toISOString(),
        actor: actorFromSession(session),
        householdId,
        summary: `Updated household ${h.name}`,
      });
      const active = d.guests.filter((g) => g.householdId === h.id && !g.archived);
      const primary = active.find((g) => g.isPrimary) ?? active[0] ?? null;
      return clone({ ...h, activeGuestCount: active.length, primaryGuestId: primary?.id ?? null });
    });
  },

  async moveGuestHousehold(guestId: string, input: MoveGuestHouseholdInput): Promise<MoveGuestHouseholdResult> {
    await simulateRequest();
    const session = requireSession('guests.manage');
    return mutate((d) => {
      const guest = d.guests.find((g) => g.id === guestId);
      if (!guest) throw new ServiceError('NOT_FOUND', 'Guest not found.');
      if (guest.plusOneOf) throw new ServiceError('CONFLICT', 'Named plus-ones cannot be moved independently.');
      const source = d.households.find((h) => h.id === guest.householdId)!;
      let target: Household;
      if ('splitToNewHousehold' in input) {
        const splitName = input.splitToNewHousehold.name.trim();
        if (!splitName) throw new ServiceError('VALIDATION', 'New household name is required.');
        if (d.households.some((h) => norm(h.name) === norm(splitName))) {
          throw new ServiceError('CONFLICT', 'A household with this name already exists.');
        }
        target = {
          id: createId('hh'),
          name: splitName,
          salutation: input.splitToNewHousehold.salutation?.trim() || guest.firstName,
          seatsAllocated: 1 + (input.splitToNewHousehold.plusOneAllowed ? 1 : 0),
          plusOneAllowed: !!input.splitToNewHousehold.plusOneAllowed,
          tags: [...new Set((input.splitToNewHousehold.tags ?? []).map((t) => t.trim()).filter(Boolean))],
        };
        d.households.push(target);
        d.invitations.push({ id: createId('inv'), householdId: target.id, token: createInvitationToken(), status: 'not_sent', expiresAt: d.wedding.reception.end });
      } else {
        const found = d.households.find((h) => h.id === input.targetHouseholdId);
        if (!found) throw new ServiceError('NOT_FOUND', 'Target household not found.');
        target = found;
      }
      if (target.id === source.id) throw new ServiceError('VALIDATION', 'Guest is already in that household.');
      const wasPrimary = guest.isPrimary;
      guest.householdId = target.id;
      const targetHasPrimary = d.guests.some((g) => g.householdId === target.id && g.id !== guest.id && g.isPrimary && !g.archived);
      const makePrimary = 'splitToNewHousehold' in input ? true : Boolean(input.makePrimary) || !targetHasPrimary;
      if (makePrimary) {
        d.guests.filter((g) => g.householdId === target.id).forEach((g) => {
          g.isPrimary = g.id === guest.id;
        });
      } else {
        guest.isPrimary = false;
      }
      if (wasPrimary) {
        const nextPrimary = d.guests.find((g) => g.householdId === source.id && !g.archived && !g.plusOneOf);
        if (nextPrimary) nextPrimary.isPrimary = true;
      }
      const recalc = (h: Household) => {
        const count = d.guests.filter((g) => g.householdId === h.id && !g.archived && !g.plusOneOf).length;
        h.seatsAllocated = Math.max(1, count + (h.plusOneAllowed ? 1 : 0));
      };
      recalc(source);
      recalc(target);
      d.audit.push({
        id: createId('evt'),
        type: 'guest.moved_household',
        at: new Date(clock.now()).toISOString(),
        actor: actorFromSession(session),
        householdId: target.id,
        summary: `Moved ${guest.firstName} ${guest.lastName} from ${source.name} to ${target.name}`,
      });
      return clone({ guest, sourceHousehold: source, targetHousehold: target });
    });
  },

  async updateGuest(guestId: string, update: GuestUpdate): Promise<Guest> {
    await simulateRequest();
    const session = requireSession('guests.manage');
    const errors: Record<string, string> = {};
    if (update.firstName !== undefined && !update.firstName.trim()) errors.firstName = 'First name is required.';
    if (update.lastName !== undefined && !update.lastName.trim()) errors.lastName = 'Last name is required.';
    if (update.email && !EMAIL.test(update.email)) errors.email = 'Enter a valid email address.';
    if (update.notes && update.notes.length > 500) errors.notes = 'Notes must be under 500 characters.';
    if (update.dietaryNotes && update.dietaryNotes.length > 500) errors.dietaryNotes = 'Dietary notes must be under 500 characters.';
    if (Object.keys(errors).length) throw new ServiceError('VALIDATION', 'Please check the highlighted fields.', errors);
    return mutate((db) => {
      const guest = db.guests.find((g) => g.id === guestId);
      if (!guest) throw new ServiceError('NOT_FOUND', 'Guest not found.');
      Object.assign(guest, {
        ...update,
        email: update.email !== undefined ? update.email.trim() || undefined : guest.email,
        phone: update.phone !== undefined ? update.phone.trim() || undefined : guest.phone,
        notes: update.notes !== undefined ? update.notes.trim() || undefined : guest.notes,
        dietaryNotes: update.dietaryNotes !== undefined ? update.dietaryNotes.trim() || undefined : guest.dietaryNotes,
      });
      db.audit.push({ id: createId('evt'), type: 'guest.updated', at: new Date(clock.now()).toISOString(), actor: actorFromSession(session), householdId: guest.householdId, summary: `Updated details for ${guest.firstName} ${guest.lastName}` });
      return clone(guest);
    });
  },

  async archiveGuest(guestId: string): Promise<void> {
    await simulateRequest();
    const session = requireSession('guests.manage');
    mutate((db) => {
      const guest = db.guests.find((g) => g.id === guestId);
      if (!guest) throw new ServiceError('NOT_FOUND', 'Guest not found.');
      guest.archived = true;
      db.seats = db.seats.filter((s) => s.guestId !== guestId);
      db.audit.push({ id: createId('evt'), type: 'guest.archived', at: new Date(clock.now()).toISOString(), actor: actorFromSession(session), householdId: guest.householdId, summary: `Archived ${guest.firstName} ${guest.lastName}` });
    });
  },

  async restoreGuest(guestId: string): Promise<void> {
    await simulateRequest();
    requireSession('guests.manage');
    mutate((db) => {
      const guest = db.guests.find((g) => g.id === guestId);
      if (guest) guest.archived = false;
    });
  },

  async setPlusOneAllowed(householdId: string, allowed: boolean): Promise<Household> {
    await simulateRequest();
    const session = requireSession('guests.manage');
    return mutate((db) => {
      const h = db.households.find((x) => x.id === householdId);
      if (!h) throw new ServiceError('NOT_FOUND', 'Household not found.');
      const rsvp = db.rsvps.find((r) => r.householdId === householdId);
      if (!allowed && rsvp?.plusOne)
        throw new ServiceError('CONFLICT', `${rsvp.plusOne.fullName} is already confirmed as a plus-one. Ask the guest to update their RSVP first.`);
      if (h.plusOneAllowed !== allowed) {
        h.plusOneAllowed = allowed;
        h.seatsAllocated += allowed ? 1 : -1;
      }
      db.audit.push({ id: createId('evt'), type: 'plusone.permission_changed', at: new Date(clock.now()).toISOString(), actor: actorFromSession(session), householdId, summary: allowed ? 'Plus-one allowed' : 'Plus-one removed' });
      return clone(h);
    });
  },

  async importGuests(rows: ImportGuestRow[]): Promise<ImportResult> {
    await simulateRequest(600, 1200);
    const session = requireSession('guests.manage');
    // Server re-validates every row.
    rows.forEach((r, i) => {
      if (!r.firstName.trim() || !r.lastName.trim() || !r.householdName.trim())
        throw new ServiceError('VALIDATION', `Row ${i + 1} is missing a required field.`);
      if (r.email && !EMAIL.test(r.email)) throw new ServiceError('VALIDATION', `Row ${i + 1} has an invalid email.`);
    });
    return mutate((db) => {
      const now = new Date(clock.now()).toISOString();
      const byHousehold = new Map<string, ImportGuestRow[]>();
      rows.forEach((r) => byHousehold.set(r.householdName.trim(), [...(byHousehold.get(r.householdName.trim()) ?? []), r]));
      let guestsCreated = 0;
      for (const [name, members] of byHousehold) {
        const householdId = createId('hh');
        const plusOneAllowed = members.some((m) => m.plusOneAllowed);
        db.households.push({
          id: householdId,
          name,
          salutation: members.map((m) => m.firstName).join(members.length === 2 ? ' & ' : ', '),
          seatsAllocated: members.length + (plusOneAllowed ? 1 : 0),
          plusOneAllowed,
          tags: [...new Set(members.flatMap((m) => m.tags))],
        });
        members.forEach((m, i) => {
          db.guests.push({
            id: createId('guest'),
            householdId,
            firstName: m.firstName.trim(),
            lastName: m.lastName.trim(),
            email: m.email?.trim() || undefined,
            phone: m.phone?.trim() || undefined,
            ageGroup: m.ageGroup,
            isPrimary: i === 0,
            archived: false,
            createdAt: now,
          });
          guestsCreated++;
        });
        db.invitations.push({ id: createId('inv'), householdId, token: createInvitationToken(), status: 'not_sent', expiresAt: db.wedding.reception.end });
      }
      db.audit.push({ id: createId('evt'), type: 'guest.imported', at: now, actor: actorFromSession(session), summary: `Imported ${guestsCreated} guests in ${byHousehold.size} households` });
      return { householdsCreated: byHousehold.size, guestsCreated };
    });
  },

  async createGuests(request: CreateGuestsRequest): Promise<CreateGuestsResult> {
    await simulateRequest(400, 800);
    const session = requireSession('guests.manage');
    const db = getDb();
    const errors: Record<string, string> = {};
    if (!request.guests.length) throw new ServiceError('VALIDATION', 'Add at least one guest.');
    if (request.household.kind === 'new') {
      const name = request.household.name.trim();
      if (!name) errors.householdName = 'Name the invitation group, e.g. “Bennett family”.';
      else if (db.households.some((h) => norm(h.name) === norm(name))) errors.householdName = 'An invitation group with this name already exists. Choose it from the list instead.';
    } else if (!db.households.some((h) => h.id === (request.household as { householdId: string }).householdId)) {
      errors.household = 'Choose an invitation group.';
    }
    request.guests.forEach((g, i) => validateNewGuest(db, g, i, errors));
    // Two identical people in the same request.
    const seen = new Map<string, number>();
    request.guests.forEach((g, i) => {
      const key = `${norm(g.firstName)} ${norm(g.lastName)}`;
      if (key.trim() && seen.has(key)) errors[`guest.${i}.firstName`] = 'This guest is listed twice.';
      seen.set(key, i);
    });
    if (Object.keys(errors).length) throw new ServiceError('VALIDATION', 'Please check the highlighted fields.', errors);

    if (!request.allowDuplicates) {
      const dupes: Record<string, string> = {};
      request.guests.forEach((g, i) => {
        const found = findDuplicateGuests(db, g);
        if (found.length) {
          const who = found.map((x) => `${x.firstName} ${x.lastName} (${db.households.find((h) => h.id === x.householdId)?.name ?? 'unknown group'})`).join(', ');
          dupes[`guest.${i}`] = `Possible duplicate of ${who}.`;
        }
      });
      if (Object.keys(dupes).length) throw new ServiceError('CONFLICT', 'Some of these guests may already be on your list.', dupes);
    }

    return mutate((d) => {
      const now = new Date(clock.now()).toISOString();
      let household: Household;
      let isNew = false;
      if (request.household.kind === 'new') {
        isNew = true;
        const adults = request.guests.filter((g) => g.ageGroup === 'adult');
        const greet = (adults.length ? adults : request.guests).map((g) => g.firstName.trim());
        household = {
          id: createId('hh'),
          name: request.household.name.trim(),
          salutation: request.household.salutation?.trim() || (greet.length <= 2 ? greet.join(' & ') : `${greet.slice(0, -1).join(', ')} & ${greet.at(-1)}`),
          seatsAllocated: request.guests.length + (request.plusOneAllowed ? 1 : 0),
          plusOneAllowed: request.plusOneAllowed,
          tags: request.household.tags ?? [],
        };
        d.households.push(household);
        d.invitations.push({ id: createId('inv'), householdId: household.id, token: createInvitationToken(), status: 'not_sent', expiresAt: d.wedding.reception.end });
      } else {
        const id = request.household.householdId;
        household = d.households.find((h) => h.id === id)!;
        household.seatsAllocated += request.guests.length;
        if (request.plusOneAllowed && !household.plusOneAllowed) {
          household.plusOneAllowed = true;
          household.seatsAllocated += 1;
        }
      }
      const hasPrimary = d.guests.some((g) => g.householdId === household.id && g.isPrimary && !g.archived);
      const created: Guest[] = request.guests.map((g, i) => ({
        id: createId('guest'),
        householdId: household.id,
        firstName: g.firstName.trim(),
        lastName: g.lastName.trim(),
        email: g.email?.trim() || undefined,
        phone: g.phone?.trim() || undefined,
        ageGroup: g.ageGroup,
        isPrimary: !hasPrimary && i === 0,
        notes: g.notes?.trim() || undefined,
        dietaryNotes: (g.dietaryNotes ?? g.dietaryRestrictions)?.trim() || undefined,
        archived: false,
        createdAt: now,
      }));
      d.guests.push(...created);
      created.forEach((guest, i) => {
        const g = request.guests[i]!;
        if (g.rsvpStatus !== 'pending') applyResponse(d, guest, g.rsvpStatus, g.mealOptionId, g.dietaryRestrictions?.trim(), now);
      });
      const names = created.map((g) => `${g.firstName} ${g.lastName}`).join(', ');
      d.audit.push({
        id: createId('evt'),
        type: 'guest.created',
        at: now,
        actor: actorFromSession(session),
        householdId: household.id,
        summary: isNew ? `Added ${names} (new invitation group)` : `Added ${names} to ${household.name}`,
      });
      return clone({ household, guests: created });
    });
  },

  async updateGuestResponse(guestId: string, update: GuestResponseUpdate): Promise<GuestRow> {
    await simulateRequest();
    const session = requireSession('rsvps.manage');
    const db = getDb();
    const guest = db.guests.find((g) => g.id === guestId);
    if (!guest) throw new ServiceError('NOT_FOUND', 'Guest not found.');
    const row = buildGuestRows(db, true).find((r) => r.guest.id === guestId)!;
    const status = update.rsvpStatus ?? row.rsvpStatus;
    const meal = update.mealOptionId === undefined ? row.mealOptionId : update.mealOptionId ?? undefined;
    const dietary = update.dietaryRestrictions === undefined ? row.dietary : update.dietaryRestrictions.trim();
    const errors: Record<string, string> = {};
    if (guest.plusOneOf && status !== 'attending') errors.rsvpStatus = 'Plus-ones are removed from the RSVP by the guest, or by turning off the plus-one.';
    if (meal && status === 'attending') {
      const option = db.wedding.meals.find((m) => m.id === meal);
      const offered = mealsOfferedTo(db.wedding.meals, rsvpForHousehold(db, guest.householdId));
      if (!option || !offered.some((m) => m.id === meal)) errors.meal = 'Choose one of the current menu options.';
      else if (option.childrenOnly && guest.ageGroup !== 'child') errors.meal = 'This option is for children only.';
    }
    if (dietary && dietary.length > db.wedding.rsvp.limits.dietary) errors.dietary = `Keep this under ${db.wedding.rsvp.limits.dietary} characters.`;
    if (Object.keys(errors).length) throw new ServiceError('VALIDATION', 'Please check the highlighted fields.', errors);
    return mutate((d) => {
      const now = new Date(clock.now()).toISOString();
      const g = d.guests.find((x) => x.id === guestId)!;
      applyResponse(d, g, status, meal, dietary, now);
      const mealLabel = meal ? d.wedding.meals.find((m) => m.id === meal)?.label : undefined;
      d.audit.push({
        id: createId('evt'),
        type: 'rsvp.updated',
        at: now,
        actor: actorFromSession(session),
        householdId: g.householdId,
        summary: `${g.firstName} ${g.lastName}: ${status === 'attending' ? `attending${mealLabel ? `, ${mealLabel}` : ''}` : status === 'declined' ? 'unable to attend' : 'awaiting reply'} (updated by the team)`,
      });
      return clone(buildGuestRows(d, true).find((r) => r.guest.id === guestId)!);
    });
  },
};
