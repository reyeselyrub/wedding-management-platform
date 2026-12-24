import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/types/database.generated';
import { requireEmailDispatchConfig, requireGuestAccessConfig, type WorkerConfig } from '../config/env';
import { Errors } from '../errors/apiError';

/**
 * Typed server-side Supabase client factories using generated PostgreSQL types.
 *
 * Security & RLS architecture:
 * 1. `createPublicSupabaseClient`: Uses `SUPABASE_ANON_KEY` only (PostgreSQL `anon`
 *    role). Preserves Phase 2B default-deny RLS: `anon` has ZERO direct table grants
 *    and may call ONLY `public.get_public_wedding_site(p_slug)`.
 * 2. `createRequestScopedSupabaseClient`: Creates an isolated, per-request client
 *    carrying ONE verified user JWT (`Authorization: Bearer <token>`). Never cached
 *    or shared across requests. PostgreSQL RLS enforces `auth.uid()`, `wedding_id`,
 *    role permissions, and `aal2` on every query.
 * 3. `createAdminSupabaseClient`: Explicitly segregated narrow-use factory requiring
 *    `SUPABASE_SERVICE_ROLE_KEY`. NEVER used as a default client or to bypass RLS for
 *    ordinary dashboard operations. Reserved for future narrowly scoped server tasks
 *    (Phase 4+ invitation token hash lookup/decryption, guest RSVP atomic RPC, webhooks).
 */

export type TypedSupabaseClient = SupabaseClient<Database>;

const WORKER_CLIENT_OPTIONS = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
} as const;

export function createPublicSupabaseClient(config: WorkerConfig): TypedSupabaseClient {
  return createClient<Database>(config.supabaseUrl, config.supabaseAnonKey, {
    ...WORKER_CLIENT_OPTIONS,
  });
}

export function createRequestScopedSupabaseClient(
  config: WorkerConfig,
  verifiedAccessToken: string,
): TypedSupabaseClient {
  const token = verifiedAccessToken.trim();
  if (!token) {
    throw Errors.unauthenticated('A verified user access token is required for request-scoped database access.');
  }

  return createClient<Database>(config.supabaseUrl, config.supabaseAnonKey, {
    ...WORKER_CLIENT_OPTIONS,
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
}

export function createAdminSupabaseClient(config: WorkerConfig): TypedSupabaseClient {
  if (!config.supabaseServiceRoleKey) {
    throw Errors.notConfigured('Administrative database credentials are not configured for this environment.');
  }

  return createClient<Database>(config.supabaseUrl, config.supabaseServiceRoleKey, {
    ...WORKER_CLIENT_OPTIONS,
  });
}

/**
 * Narrowly scoped database client executing as PostgreSQL role `guest_access_manager`.
 * Has ZERO direct table privileges and EXECUTE ONLY on `public.guest_*` invitation
 * verification & guest session RPCs (never `service_role`, never `bff_session_manager`).
 */
export function createGuestAccessSupabaseClient(config: WorkerConfig): TypedSupabaseClient {
  const ready = requireGuestAccessConfig(config);
  return createClient<Database>(ready.supabaseUrl, ready.supabaseAnonKey, {
    ...WORKER_CLIENT_OPTIONS,
    global: {
      headers: {
        Authorization: `Bearer ${ready.guestAccessDbKey}`,
      },
    },
  });
}

/**
 * Narrowly scoped database client executing as PostgreSQL role `email_dispatch_manager`.
 * Has ZERO direct table privileges and EXECUTE ONLY on outbox job claiming,
 * fenced completion, and verified webhook ingestion RPCs.
 */
export function createEmailDispatchSupabaseClient(config: WorkerConfig): TypedSupabaseClient {
  const ready = requireEmailDispatchConfig(config);
  return createClient<Database>(ready.supabaseUrl, ready.supabaseAnonKey, {
    ...WORKER_CLIENT_OPTIONS,
    global: {
      headers: {
        Authorization: `Bearer ${ready.emailDispatchDbKey}`,
      },
    },
  });
}
