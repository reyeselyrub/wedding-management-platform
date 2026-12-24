import type { Context } from 'hono';
import { requireAuthConfig } from '../config/env';
import { Errors } from '../errors/apiError';
import { uuidParamSchema, zodFieldErrors } from '../schemas/common';
import {
  createTeamInvitationSchema,
  selectActiveWeddingSchema,
  updateTeamMemberRoleSchema,
} from '../schemas/team';
import {
  createTeamInvitation,
  listWeddingTeam,
  removeTeamMember,
  resendTeamInvitation,
  revokeTeamInvitation,
  switchActiveWedding,
  updateTeamMemberRole,
  type TeamServiceDeps,
} from '../services/teamService';
import type { WorkerAppEnv } from '../types/context';
import { verifySessionBoundCsrf } from './mfaHandlers';

function resolveTrustedOrigin(c: Context<WorkerAppEnv>, fallbackOrigins: readonly string[]): string {
  const originHeader = c.req.header('Origin')?.trim();
  if (originHeader && fallbackOrigins.includes(originHeader)) {
    return originHeader;
  }
  return fallbackOrigins[0] ?? 'http://127.0.0.1:5173';
}

export function createListTeamHandler() {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();

    c.header('Cache-Control', 'no-store');
    const overview = await listWeddingTeam(config, auth.principal);
    return c.json({ ...overview, requestId: c.get('requestId') }, 200);
  };
}

export function createInviteTeamMemberHandler(deps: TeamServiceDeps = {}) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const parsed = createTeamInvitationSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Please provide a valid name, email, and permitted role.', zodFieldErrors(parsed.error.issues));
    }

    const trustedOrigin = resolveTrustedOrigin(c, config.trustedOrigins);
    const result = await createTeamInvitation(
      config,
      auth.principal,
      parsed.data,
      trustedOrigin,
      c.get('requestId'),
      c.get('logger'),
      deps,
    );

    return c.json({ ...result, requestId: c.get('requestId') }, 201);
  };
}

export function createResendTeamInvitationHandler(deps: TeamServiceDeps = {}) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const idParsed = uuidParamSchema.safeParse(c.req.param('invitationId'));
    if (!idParsed.success) {
      throw Errors.validation('Invalid invitation identifier.');
    }

    const trustedOrigin = resolveTrustedOrigin(c, config.trustedOrigins);
    const result = await resendTeamInvitation(
      config,
      auth.principal,
      idParsed.data,
      trustedOrigin,
      c.get('requestId'),
      c.get('logger'),
      deps,
    );

    return c.json({ ...result, requestId: c.get('requestId') }, 200);
  };
}

export function createRevokeTeamInvitationHandler(deps: TeamServiceDeps = {}) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const idParsed = uuidParamSchema.safeParse(c.req.param('invitationId'));
    if (!idParsed.success) {
      throw Errors.validation('Invalid invitation identifier.');
    }

    const result = await revokeTeamInvitation(
      config,
      auth.principal,
      idParsed.data,
      c.get('requestId'),
      c.get('logger'),
      deps,
    );

    return c.json({ ...result, requestId: c.get('requestId') }, 200);
  };
}

export function createUpdateTeamMemberRoleHandler(deps: TeamServiceDeps = {}) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const userIdParsed = uuidParamSchema.safeParse(c.req.param('userId'));
    if (!userIdParsed.success) {
      throw Errors.validation('Invalid team member identifier.');
    }

    const parsed = updateTeamMemberRoleSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('Select a valid permitted role.', zodFieldErrors(parsed.error.issues));
    }

    const member = await updateTeamMemberRole(
      config,
      auth.principal,
      userIdParsed.data,
      parsed.data.role,
      c.get('requestId'),
      c.get('logger'),
      deps,
    );

    return c.json({ member, requestId: c.get('requestId') }, 200);
  };
}

export function createRemoveTeamMemberHandler(deps: TeamServiceDeps = {}) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const userIdParsed = uuidParamSchema.safeParse(c.req.param('userId'));
    if (!userIdParsed.success) {
      throw Errors.validation('Invalid team member identifier.');
    }

    const result = await removeTeamMember(
      config,
      auth.principal,
      userIdParsed.data,
      c.get('requestId'),
      c.get('logger'),
      deps,
    );

    return c.json({ ...result, requestId: c.get('requestId') }, 200);
  };
}

export function createSelectActiveWeddingHandler(deps: TeamServiceDeps = {}) {
  return async (c: Context<WorkerAppEnv>) => {
    const config = requireAuthConfig(c.get('config'));
    const auth = c.get('auth');
    if (auth.kind !== 'authenticated') throw Errors.unauthenticated();
    await verifySessionBoundCsrf(c);

    c.header('Cache-Control', 'no-store');

    const parsed = selectActiveWeddingSchema.safeParse(c.get('parsedJsonBody'));
    if (!parsed.success) {
      throw Errors.validation('A valid wedding identifier is required.', zodFieldErrors(parsed.error.issues));
    }

    const result = await switchActiveWedding(config, auth.principal, parsed.data.weddingId, deps);
    return c.json({ ...result, requestId: c.get('requestId') }, 200);
  };
}
