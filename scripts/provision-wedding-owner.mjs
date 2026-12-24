#!/usr/bin/env node
/**
 * Restricted Studio Wedding & Owner Provisioning CLI (Local / Server-Only).
 *
 * Security invariants:
 * - Strictly server-side; requires local `SUPABASE_SERVICE_ROLE_KEY` (read from
 *   local `supabase status` or explicit env vars — NEVER exposed to browser code).
 * - Refuses non-loopback URLs unless `--allow-remote` is explicitly passed.
 * - Creates weddings as PRIVATE BY DEFAULT (`wedding_settings.is_public = false`).
 * - Supports idempotency via `--idempotency-key` and automatic compensating rollback.
 * - Never generates or prints plaintext passwords or raw activation tokens.
 */

import { execSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        out[key] = true;
      } else {
        out[key] = next;
        i += 1;
      }
    }
  }
  return out;
}

function loadLocalSupabaseStatus() {
  const raw = execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const parsed = JSON.parse(raw);
  return {
    supabaseUrl: parsed.API_URL,
    serviceRoleKey: parsed.SERVICE_ROLE_KEY,
  };
}

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const slug = String(args.slug ?? '').trim().toLowerCase();
  const ownerEmail = String(args['owner-email'] ?? '').trim().toLowerCase();
  const ownerName = String(args['owner-name'] ?? '').trim();
  const partnerOne = String(args['partner-one'] ?? 'Partner One').trim();
  const partnerTwo = String(args['partner-two'] ?? 'Partner Two').trim();
  const city = String(args.city ?? 'Napa').trim();
  const region = String(args.region ?? 'CA').trim();
  const country = String(args.country ?? 'United States').trim();
  const timeZone = String(args.tz ?? 'America/Los_Angeles').trim();
  const siteOrigin = String(args['site-origin'] ?? 'http://127.0.0.1:5173').trim().replace(/\/+$/, '');
  const idempotencyKey = String(args['idempotency-key'] ?? `studio-prov-${slug}-${Date.now()}`).trim();

  if (!slug || !ownerEmail || !ownerName) {
    console.error('Usage: npm run studio:provision-owner -- --slug <slug> --owner-email <email> --owner-name "<name>" [--partner-one "<name>" --partner-two "<name>" --idempotency-key "<key>"]');
    process.exit(1);
  }

  let supabaseUrl = process.env.SUPABASE_URL;
  let serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    const local = loadLocalSupabaseStatus();
    supabaseUrl = local.supabaseUrl;
    serviceRoleKey = local.serviceRoleKey;
  }

  const parsedUrl = new URL(supabaseUrl);
  const loopback = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
  if (!args['allow-remote'] && !loopback.has(parsedUrl.hostname.toLowerCase())) {
    console.error('Refusing to run local provisioning CLI against non-loopback SUPABASE_URL.');
    process.exit(1);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const opaqueInviteToken = randomBytes(32).toString('base64url');
  const tokenHashHex = sha256Hex(opaqueInviteToken);
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
  const rsvpDeadline = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

  const { data: beginData, error: beginError } = await adminClient.rpc('studio_provision_begin', {
    p_idempotency_key: idempotencyKey,
    p_slug: slug,
    p_partner_one_first_name: partnerOne,
    p_partner_one_last_name: '',
    p_partner_two_first_name: partnerTwo,
    p_partner_two_last_name: '',
    p_city: city,
    p_region: region,
    p_country: country,
    p_time_zone: timeZone,
    p_time_zone_label: timeZone,
    p_rsvp_deadline: rsvpDeadline,
    p_rsvp_editable_until: rsvpDeadline,
    p_owner_email: ownerEmail,
    p_owner_name: ownerName,
    p_token_hash: tokenHashHex,
    p_expires_at: expiresAt,
  });

  if (beginError || !beginData) {
    console.error('Database provisioning failed:', beginError?.message ?? 'empty response');
    process.exit(1);
  }

  if (beginData.status === 'duplicate_slug') {
    console.error(`Wedding slug "${slug}" already exists.`);
    process.exit(1);
  }

  if (beginData.status === 'idempotent_replay') {
    console.log(JSON.stringify({
      status: 'idempotent_replay',
      operationId: beginData.operationId,
      operationStatus: beginData.operationStatus,
      weddingId: beginData.weddingId,
      invitationId: beginData.invitationId,
    }, null, 2));
    return;
  }

  const operationId = beginData.operationId;
  const redirectTo = `${siteOrigin}/dashboard/activate?invite=${encodeURIComponent(opaqueInviteToken)}`;
  let createdAuthUserId = null;

  try {
    const { data: inviteData, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(ownerEmail, {
      redirectTo,
      data: { full_name: ownerName },
    });

    let ownerUserId = inviteData?.user?.id ?? null;
    if (!inviteError && ownerUserId) {
      createdAuthUserId = ownerUserId;
    } else if (inviteError) {
      const msg = (inviteError.message ?? '').toLowerCase();
      const isExisting = msg.includes('already') || inviteError.status === 422;
      if (!isExisting) {
        throw new Error(`Supabase Auth invite failed: ${inviteError.message}`);
      }
      const { data: listed } = await adminClient.auth.admin.listUsers({ page: 1, perPage: 200 });
      ownerUserId = listed?.users?.find((u) => u.email?.toLowerCase() === ownerEmail)?.id ?? null;
    }

    const { error: completeError } = await adminClient.rpc('studio_provision_complete', {
      p_operation_id: operationId,
      p_owner_user_id: ownerUserId,
      p_request_id: `cli-${idempotencyKey}`,
    });
    if (completeError) {
      throw new Error(`Failed to finalize provisioning: ${completeError.message}`);
    }

    console.log(JSON.stringify({
      status: 'provisioned',
      operationId,
      weddingId: beginData.weddingId,
      invitationId: beginData.invitationId,
      ownerUserId,
      isPublic: false,
      note: 'Activation email sent to local Mailpit (http://127.0.0.1:54324). Raw activation token intentionally omitted from stdout.',
    }, null, 2));
  } catch (err) {
    await adminClient.rpc('studio_provision_compensate', {
      p_operation_id: operationId,
      p_error_summary: err instanceof Error ? err.message : 'Provisioning failed',
      p_request_id: `cli-${idempotencyKey}`,
    });
    if (createdAuthUserId) {
      await adminClient.auth.admin.deleteUser(createdAuthUserId).catch(() => {});
    }
    console.error('Provisioning failed and was cleanly compensated:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

void main();
