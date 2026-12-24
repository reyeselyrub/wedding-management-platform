import type { Context } from 'hono';
import { Errors } from '../errors/apiError';
import { uuidSchema, zodFieldErrors } from '../schemas/common';
import {
  deleteContentQuerySchema,
  listMessagesQuerySchema,
  listSongsQuerySchema,
  moderateSongRequestSchema,
  updateGuestMessageStateSchema,
} from '../schemas/guestContent';
import {
  deleteGuestMessage,
  deleteSongRequest,
  getMessagesSummary,
  getSongsSummary,
  listGuestMessages,
  listSongRequests,
  moderateSongRequest,
  updateGuestMessageState,
} from '../services/guestContentService';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

export function createListSongsHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = listSongsQuerySchema.safeParse({
      includeArchived: url.searchParams.get('includeArchived') ?? undefined,
      status: url.searchParams.get('status') ?? undefined,
      q: url.searchParams.get('q') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid song filter parameters.', zodFieldErrors(parsed.error.issues));
    }

    const songs = await listSongRequests(config, auth.principal, parsed.data);
    return c.json(songs, 200);
  };
}

export function createGetSongsSummaryHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = listSongsQuerySchema.safeParse({
      includeArchived: url.searchParams.get('includeArchived') ?? undefined,
      status: url.searchParams.get('status') ?? undefined,
      q: url.searchParams.get('q') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid song filter parameters.', zodFieldErrors(parsed.error.issues));
    }

    const summary = await getSongsSummary(config, auth.principal, parsed.data);
    return c.json(summary, 200);
  };
}

export function createGetApprovedPlaylistHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const summary = await getSongsSummary(config, auth.principal);
    return c.json(
      {
        playlist: summary.approvedPlaylist,
        approvedCount: summary.statistics.approvedPlaylistCount,
      },
      200,
    );
  };
}

export function createModerateSongHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('songId'));
    if (!idParsed.success) throw Errors.validation('Invalid song request identifier.');

    const parsed = moderateSongRequestSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Invalid song moderation update.', zodFieldErrors(parsed.error.issues));
    }

    const updated = await moderateSongRequest(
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

export function createDeleteSongHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('songId'));
    if (!idParsed.success) throw Errors.validation('Invalid song request identifier.');

    const url = new URL(c.req.url);
    const queryParsed = deleteContentQuerySchema.safeParse({
      expectedVersion: url.searchParams.get('expectedVersion') ?? undefined,
    });
    if (!queryParsed.success) {
      throw Errors.validation('Invalid expectedVersion parameter.', zodFieldErrors(queryParsed.error.issues));
    }

    const deleted = await deleteSongRequest(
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

export function createListMessagesHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = listMessagesQuerySchema.safeParse({
      includeArchived: url.searchParams.get('includeArchived') ?? undefined,
      readState: url.searchParams.get('readState') ?? undefined,
      q: url.searchParams.get('q') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid message filter parameters.', zodFieldErrors(parsed.error.issues));
    }

    const messages = await listGuestMessages(config, auth.principal, parsed.data);
    return c.json(messages, 200);
  };
}

export function createGetMessagesSummaryHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const url = new URL(c.req.url);
    const parsed = listMessagesQuerySchema.safeParse({
      includeArchived: url.searchParams.get('includeArchived') ?? undefined,
      readState: url.searchParams.get('readState') ?? undefined,
      q: url.searchParams.get('q') ?? undefined,
    });
    if (!parsed.success) {
      throw Errors.validation('Invalid message filter parameters.', zodFieldErrors(parsed.error.issues));
    }

    const summary = await getMessagesSummary(config, auth.principal, parsed.data);
    return c.json(summary, 200);
  };
}

export function createUpdateMessageStateHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('messageId'));
    if (!idParsed.success) throw Errors.validation('Invalid guest message identifier.');

    const parsed = updateGuestMessageStateSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Invalid guest message update.', zodFieldErrors(parsed.error.issues));
    }

    const updated = await updateGuestMessageState(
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

export function createDeleteMessageHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);
    const config = c.get('config');
    if (!config) throw Errors.notConfigured();

    const idParsed = uuidSchema.safeParse(c.req.param('messageId'));
    if (!idParsed.success) throw Errors.validation('Invalid guest message identifier.');

    const url = new URL(c.req.url);
    const queryParsed = deleteContentQuerySchema.safeParse({
      expectedVersion: url.searchParams.get('expectedVersion') ?? undefined,
    });
    if (!queryParsed.success) {
      throw Errors.validation('Invalid expectedVersion parameter.', zodFieldErrors(queryParsed.error.issues));
    }

    const deleted = await deleteGuestMessage(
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
