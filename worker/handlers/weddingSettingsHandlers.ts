import type { Context } from 'hono';
import { Errors } from '../errors/apiError';
import { zodFieldErrors } from '../schemas/common';
import { patchWeddingSettingsSchema, updateWeddingPayloadSchema } from '../schemas/weddingSettings';
import {
  getAuthenticatedWedding,
  patchAuthenticatedWeddingSettings,
  updateAuthenticatedWedding,
} from '../services/weddingSettingsService';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

/**
 * `GET /api/v1/wedding`
 * - Authenticated AAL2 active wedding member: returns hydrated real wedding & settings.
 * - Unauthenticated or AAL1: fails closed (private wedding settings are NEVER exposed publicly).
 */
export function createGetWeddingHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') {
      throw Errors.unauthenticated('Authentication is required to load private wedding settings.');
    }
    if (auth.principal.aal !== 'aal2') {
      throw Errors.forbidden('Authenticator-based multi-factor authentication (AAL2) is required.');
    }
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const wedding = await getAuthenticatedWedding(config, auth.principal);
    return c.json(wedding, 200);
  };
}

/**
 * `GET /api/v1/wedding/settings`
 * Explicitly authenticated AAL2 route returning full wedding settings & metadata.
 */
export function createGetWeddingSettingsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const wedding = await getAuthenticatedWedding(config, auth.principal);
    return c.json({ wedding, settings: wedding.settings, requestId: c.get('requestId') }, 200);
  };
}

/**
 * `PUT /api/v1/wedding`
 * Full atomic update of wedding settings, schedule events, and editorial content.
 */
export function createUpdateWeddingHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = updateWeddingPayloadSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the wedding settings fields.', zodFieldErrors(parsed.error.issues));
    }

    const updated = await updateAuthenticatedWedding(config, auth.principal, parsed.data, c.get('logger'));
    return c.json(updated, 200);
  };
}

/**
 * `PATCH /api/v1/wedding/settings`
 * Partial atomic update of wedding settings (couple names, dates, timezone, capacity,
 * contact, and owner-only visibility/Reply-To preferences).
 */
export function createPatchWeddingSettingsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const parsed = patchWeddingSettingsSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please check the wedding settings fields.', zodFieldErrors(parsed.error.issues));
    }

    const updated = await patchAuthenticatedWeddingSettings(config, auth.principal, parsed.data, c.get('logger'));
    return c.json({ wedding: updated, settings: updated.settings, requestId: c.get('requestId') }, 200);
  };
}
