import type { Context } from 'hono';
import { Errors } from '../errors/apiError';
import { uuidSchema, zodFieldErrors } from '../schemas/common';
import {
  createMealOptionSchema,
  deleteMealOptionQuerySchema,
  reorderMealOptionsSchema,
  updateMealOptionSchema,
} from '../schemas/meals';
import {
  createMealOption,
  deleteMealOption,
  getMealSummary,
  listMealOptions,
  reorderMealOptions,
  updateMealOption,
} from '../services/mealService';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

export function createListMealOptionsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const options = await listMealOptions(config, auth.principal);
    return c.json(options, 200);
  };
}

export function createCreateMealOptionHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = createMealOptionSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the highlighted fields.', zodFieldErrors(parsed.error.issues));
    }

    const created = await createMealOption(
      config,
      auth.principal,
      parsed.data,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json(created, 201);
  };
}

export function createUpdateMealOptionHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('mealOptionId'));
    if (!idParsed.success) throw Errors.validation('Invalid menu option identifier.');

    const parsed = updateMealOptionSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the highlighted fields.', zodFieldErrors(parsed.error.issues));
    }

    const updated = await updateMealOption(
      config,
      auth.principal,
      idParsed.data,
      parsed.data,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json(updated, 200);
  };
}

export function createReorderMealOptionsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = reorderMealOptionsSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Provide the complete ordered list of menu option IDs.', zodFieldErrors(parsed.error.issues));
    }

    const ordered = await reorderMealOptions(
      config,
      auth.principal,
      parsed.data,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json(ordered, 200);
  };
}

export function createDeleteMealOptionHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('mealOptionId'));
    if (!idParsed.success) throw Errors.validation('Invalid menu option identifier.');

    const url = new URL(c.req.url);
    const rawReassign = url.searchParams.get('reassignTo') ?? undefined;
    const queryParsed = deleteMealOptionQuerySchema.safeParse({ reassignTo: rawReassign });
    if (!queryParsed.success) {
      throw Errors.validation('Invalid reassignment target.', zodFieldErrors(queryParsed.error.issues));
    }

    const deleted = await deleteMealOption(
      config,
      auth.principal,
      idParsed.data,
      queryParsed.data.reassignTo,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json({ ...deleted, requestId: c.get('requestId') }, 200);
  };
}

export function createGetMealSummaryHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const summary = await getMealSummary(config, auth.principal);
    return c.json(summary, 200);
  };
}
