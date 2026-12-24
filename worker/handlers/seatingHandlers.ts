import type { Context } from 'hono';
import { Errors } from '../errors/apiError';
import { uuidSchema, zodFieldErrors } from '../schemas/common';
import {
  assignGuestSeatSchema,
  bulkAssignSeatingSchema,
  createSeatingTableSchema,
  deleteSeatingTableQuerySchema,
  updateSeatingTableSchema,
} from '../schemas/seating';
import {
  assignGuestSeat,
  bulkAssignSeating,
  createSeatingTable,
  deleteSeatingTable,
  getSeatingHistory,
  getSeatingPlan,
  getTableCateringSummary,
  listSeatingAssignments,
  listSeatingTables,
  updateSeatingTable,
} from '../services/seatingService';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

export function createListSeatingTablesHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const tables = await listSeatingTables(config, auth.principal);
    return c.json(tables, 200);
  };
}

export function createCreateSeatingTableHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = createSeatingTableSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the highlighted table fields.', zodFieldErrors(parsed.error.issues));
    }

    const created = await createSeatingTable(
      config,
      auth.principal,
      parsed.data,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json(created, 201);
  };
}

export function createUpdateSeatingTableHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('tableId'));
    if (!idParsed.success) throw Errors.validation('Invalid seating table identifier.');

    const parsed = updateSeatingTableSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the highlighted table fields.', zodFieldErrors(parsed.error.issues));
    }

    const updated = await updateSeatingTable(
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

export function createDeleteSeatingTableHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('tableId'));
    if (!idParsed.success) throw Errors.validation('Invalid seating table identifier.');

    const url = new URL(c.req.url);
    const rawVersion = url.searchParams.get('expectedVersion') ?? undefined;
    const queryParsed = deleteSeatingTableQuerySchema.safeParse({ expectedVersion: rawVersion });
    if (!queryParsed.success) {
      throw Errors.validation('Invalid expectedVersion parameter.', zodFieldErrors(queryParsed.error.issues));
    }

    const deleted = await deleteSeatingTable(
      config,
      auth.principal,
      idParsed.data,
      queryParsed.data.expectedVersion,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json({ ...deleted, requestId: c.get('requestId') }, 200);
  };
}

export function createGetTableCateringHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('tableId'));
    if (!idParsed.success) throw Errors.validation('Invalid seating table identifier.');

    const catering = await getTableCateringSummary(config, auth.principal, idParsed.data);
    return c.json(catering, 200);
  };
}

export function createListSeatingAssignmentsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const assignments = await listSeatingAssignments(config, auth.principal);
    return c.json(assignments, 200);
  };
}

export function createAssignGuestSeatHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('guestId'));
    if (!idParsed.success) throw Errors.validation('Invalid guest identifier.');

    const parsed = assignGuestSeatSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please provide a valid seating assignment.', zodFieldErrors(parsed.error.issues));
    }

    const assignments = await assignGuestSeat(
      config,
      auth.principal,
      idParsed.data,
      parsed.data,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json(assignments, 200);
  };
}

export function createBulkAssignSeatingHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = bulkAssignSeatingSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the selected guests and target table.', zodFieldErrors(parsed.error.issues));
    }

    const result = await bulkAssignSeating(
      config,
      auth.principal,
      parsed.data,
      c.get('requestId'),
      c.get('logger'),
    );
    return c.json({ ...result, requestId: c.get('requestId') }, 200);
  };
}

export function createGetSeatingPlanHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const plan = await getSeatingPlan(config, auth.principal);
    return c.json(plan, 200);
  };
}

export function createGetSeatingSummaryHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const plan = await getSeatingPlan(config, auth.principal);
    return c.json(
      {
        statistics: plan.statistics,
        tables: plan.tables,
        tableCatering: plan.tableCatering,
      },
      200,
    );
  };
}

export function createGetSeatingHistoryHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const history = await getSeatingHistory(config, auth.principal);
    return c.json(history, 200);
  };
}
