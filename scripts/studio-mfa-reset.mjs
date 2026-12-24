#!/usr/bin/env node
/**
 * Restricted Studio Out-of-Band MFA Recovery Reset CLI (Local Demonstration / Server-Only).
 *
 * Security invariants (Section 7):
 * - NEVER grants AAL2 or allows email-only self-service MFA bypass.
 * - Requires an open `app_security.mfa_recovery_requests` ticket created by the user
 *   and an explicit operator audit note confirming out-of-band identity verification.
 * - Removes the user's lost TOTP factor(s) via Supabase Auth Admin API.
 * - Immediately revokes ALL active BFF sessions (`studio_mfa_recovery_complete`) and
 *   records `mfa.recovery_completed` in `public.security_audit_logs`.
 * - Sends a security notification email to local Mailpit (`127.0.0.1:54325`) notifying
 *   the account holder that MFA was reset and all sessions were revoked.
 */

import { execSync } from 'node:child_process';
import net from 'node:net';
import { createClient } from '@supabase/supabase-js';
import { resolveLocalSupabasePorts } from './local-supabase-config.mjs';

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

async function sendLocalSecurityAlertEmail(to, ticketId) {
  const { mailpitSmtp } = resolveLocalSupabasePorts(process.cwd());
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: mailpitSmtp });
    const lines = [
      'EHLO wedding-site.local',
      'MAIL FROM:<security@local.wedding-studio.test>',
      `RCPT TO:<${to.replace(/[\r\n]+/g, '')}>`,
      'DATA',
      [
        'From: Wedding Studio Security <security@local.wedding-studio.test>',
        `To: ${to.replace(/[\r\n]+/g, '')}`,
        'Subject: Security alert: Your authenticator MFA was reset',
        `Date: ${new Date().toUTCString()}`,
        'Content-Type: text/plain; charset=utf-8',
        '',
        `Your authenticator MFA factor was reset under verified recovery ticket ${ticketId}.`,
        'All existing dashboard sessions have been immediately revoked.',
        'Sign in with your password to enroll a new authenticator app before accessing the dashboard.',
        'If you did not request this change, contact Eva Coding Studio immediately.',
        '.',
      ].join('\r\n'),
      'QUIT',
    ];
    let step = 0;
    socket.setTimeout(4000);
    socket.on('data', () => {
      if (step < lines.length) {
        socket.write(`${lines[step]}\r\n`);
        step += 1;
      } else {
        socket.end();
        resolve(true);
      }
    });
    socket.on('error', () => resolve(false));
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const ticketId = String(args['ticket-id'] ?? '').trim();
  const operator = String(args.operator ?? 'studio.operator').trim();
  const notes = String(args.notes ?? '').trim();

  if (!ticketId || !notes) {
    console.error('Usage: npm run studio:mfa-reset -- --ticket-id <uuid> --operator "<name>" --notes "<verification notes>"');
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
  if (!args['allow-remote'] && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsedUrl.hostname.toLowerCase())) {
    console.error('Refusing to run local MFA reset CLI against non-loopback SUPABASE_URL.');
    process.exit(1);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  // 1. Load pending ticket via service_role RPC.
  const { data: ticket, error: ticketError } = await adminClient.rpc('studio_mfa_recovery_get_ticket', {
    p_ticket_id: ticketId,
  });
  if (ticketError || !ticket || ticket.status !== 'pending') {
    console.error('Pending MFA recovery ticket not found or already resolved.');
    process.exit(1);
  }

  // 2. Delete all enrolled MFA factors for that user via Supabase Auth Admin API.
  const { data: factorsData, error: listError } = await adminClient.auth.admin.mfa.listFactors({
    userId: ticket.userId,
  });
  if (listError) {
    console.error('Unable to list user MFA factors:', listError.message);
    process.exit(1);
  }

  let removedFactors = 0;
  for (const factor of factorsData?.factors ?? []) {
    const { error: delError } = await adminClient.auth.admin.mfa.deleteFactor({
      userId: ticket.userId,
      id: factor.id,
    });
    if (delError) {
      console.error('Failed to remove MFA factor:', delError.message);
      process.exit(1);
    }
    removedFactors += 1;
  }

  // 3. Complete recovery ticket, revoke ALL active BFF sessions & write security audit log.
  const { data: completed, error: completeError } = await adminClient.rpc('studio_mfa_recovery_complete', {
    p_ticket_id: ticketId,
    p_reviewed_by: operator,
    p_resolution_notes: notes,
    p_request_id: `studio-mfa-reset-${Date.now()}`,
  });

  if (completeError || !completed || completed.status !== 'completed') {
    console.error('Failed to complete MFA recovery ticket:', completeError?.message ?? completed?.status);
    process.exit(1);
  }

  // 4. Send security notification email via local Mailpit.
  const notified = ticket.email ? await sendLocalSecurityAlertEmail(ticket.email, ticketId) : false;

  console.log(JSON.stringify({
    status: 'completed',
    ticketId,
    userId: ticket.userId,
    removedFactors,
    revokedBffSessions: completed.revokedSessions,
    securityEmailDeliveredLocally: notified,
    nextStep: 'User must sign in with password and enroll a new authenticator app (mandatory AAL2).',
  }, null, 2));
}

void main();
