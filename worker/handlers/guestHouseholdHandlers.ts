import type { Context } from 'hono';
import { Errors } from '../errors/apiError';
import { uuidSchema, zodFieldErrors } from '../schemas/common';
import {
  createGuestsRequestSchema,
  createHouseholdSchema,
  listGuestsQuerySchema,
  moveGuestHouseholdSchema,
  setHouseholdPlusOneSchema,
  updateGuestSchema,
  updateHouseholdSchema,
} from '../schemas/guests';
import {
  archiveOrRestoreGuest,
  createGuestsWithHousehold,
  createHousehold,
  getHouseholdHistory,
  listGuestRows,
  listHouseholds,
  moveGuestBetweenHouseholds,
  setHouseholdPlusOne,
  updateGuest,
  updateHousehold,
} from '../services/guestHouseholdService';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

export function createListGuestsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = listGuestsQuerySchema.safeParse({
      q: url.searchParams.get('q') ?? undefined,
      rsvp: url.searchParams.get('rsvp') ?? undefined,
      householdId: url.searchParams.get('householdId') ?? undefined,
      tag: url.searchParams.get('tag') ?? undefined,
      archived: url.searchParams.get('archived') ?? undefined,
      page: url.searchParams.get('page') ?? undefined,
      pageSize: url.searchParams.get('pageSize') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid guest query parameters.', zodFieldErrors(parsed.error.issues));
    }

    const { rows, total } = await listGuestRows(config, auth.principal, parsed.data);
    c.header('X-Total-Count', String(total));
    return c.json(rows, 200);
  };
}

export function createCreateGuestsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = createGuestsRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the highlighted fields.', zodFieldErrors(parsed.error.issues));
    }

    const created = await createGuestsWithHousehold(config, auth.principal, parsed.data, c.get('logger'));
    return c.json(created, 201);
  };
}

export function createUpdateGuestHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('guestId'));
    if (!idParsed.success) throw Errors.validation('Invalid guest identifier.');

    const parsed = updateGuestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the highlighted fields.', zodFieldErrors(parsed.error.issues));
    }

    const guest = await updateGuest(config, auth.principal, idParsed.data, parsed.data, c.get('logger'));
    return c.json(guest, 200);
  };
}

export function createArchiveGuestHandler(archive: boolean) {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('guestId'));
    if (!idParsed.success) throw Errors.validation('Invalid guest identifier.');

    const result = await archiveOrRestoreGuest(config, auth.principal, idParsed.data, archive, c.get('logger'));
    return c.json({ ...result, requestId: c.get('requestId') }, 200);
  };
}

export function createMoveGuestHouseholdHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('guestId'));
    if (!idParsed.success) throw Errors.validation('Invalid guest identifier.');

    const parsed = moveGuestHouseholdSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please select a valid target household.', zodFieldErrors(parsed.error.issues));
    }

    const result = await moveGuestBetweenHouseholds(config, auth.principal, idParsed.data, parsed.data, c.get('logger'));
    return c.json({ ...result, requestId: c.get('requestId') }, 200);
  };
}

export function createListHouseholdsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const households = await listHouseholds(config, auth.principal);
    return c.json(households, 200);
  };
}

export function createCreateHouseholdHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = createHouseholdSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the household details.', zodFieldErrors(parsed.error.issues));
    }

    const household = await createHousehold(config, auth.principal, parsed.data, c.get('logger'));
    return c.json(household, 201);
  };
}

export function createUpdateHouseholdHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('householdId'));
    if (!idParsed.success) throw Errors.validation('Invalid household identifier.');

    const parsed = updateHouseholdSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the household details.', zodFieldErrors(parsed.error.issues));
    }

    const household = await updateHousehold(config, auth.principal, idParsed.data, parsed.data, c.get('logger'));
    return c.json(household, 200);
  };
}

export function createSetHouseholdPlusOneHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('householdId'));
    if (!idParsed.success) throw Errors.validation('Invalid household identifier.');

    const parsed = setHouseholdPlusOneSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Specify whether a plus-one is allowed.', zodFieldErrors(parsed.error.issues));
    }

    const household = await setHouseholdPlusOne(config, auth.principal, idParsed.data, parsed.data.allowed, c.get('logger'));
    return c.json(household, 200);
  };
}

export function createGetHouseholdHistoryHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('householdId'));
    if (!idParsed.success) throw Errors.validation('Invalid household identifier.');

    const history = await getHouseholdHistory(config, auth.principal, idParsed.data);
    return c.json(history, 200);
  };
}
