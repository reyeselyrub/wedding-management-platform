import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

/**
 * Local-only fictional test account provisioner for Phase 3A authentication
 * testing against local Supabase GoTrue (`http://127.0.0.1:54321`).
 *
 * Security invariants:
 * - Strictly rejects non-loopback Supabase URLs (never contacts hosted projects).
 * - Accepts ONLY RFC 2606 `@example.com` or `@example.invalid` email domains.
 * - Never exposes a public registration endpoint in the application.
 * - Never prints passwords to stdout unless explicitly writing to a local test harness.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function readLocalSupabaseStatus() {
  const command = process.platform === 'win32' ? 'cmd.exe' : 'npx';
  const args =
    process.platform === 'win32'
      ? ['/d', '/s', '/c', 'npx supabase status --output json']
      : ['supabase', 'status', '--output', 'json'];

  const stdout = execFileSync(command, args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const start = stdout.indexOf('{');
  if (start === -1) throw new Error('Local Supabase is not running. Run `npm run db:start` first.');
  return JSON.parse(stdout.slice(start));
}

const email = (process.env.LOCAL_TEST_EMAIL ?? 'local-auth-test@example.com').trim().toLowerCase();
const fullName = (process.env.LOCAL_TEST_NAME ?? 'Local Auth Test User').trim();
const password = process.env.LOCAL_TEST_PASSWORD ?? `LocalTest-${randomBytes(12).toString('base64url')}!1`;

if (!/@(example\.com|example\.invalid)$/i.test(email)) {
  console.error('Refusing to provision non-example domain email. Use @example.com or @example.invalid.');
  process.exit(1);
}

const status = readLocalSupabaseStatus();
const apiUrl = String(status.API_URL ?? '').trim();
const serviceRoleKey = String(status.SERVICE_ROLE_KEY ?? '').trim();

const parsedUrl = new URL(apiUrl);
if (!LOOPBACK_HOSTS.has(parsedUrl.hostname.toLowerCase())) {
  console.error('Refusing to provision test accounts against a non-loopback Supabase URL.');
  process.exit(1);
}

const res = await fetch(`${apiUrl}/auth/v1/admin/users`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
  },
  body: JSON.stringify({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  }),
});

if (res.ok) {
  console.log(`Provisioned local fictional auth test account (${email}).`);
} else if (res.status === 422) {
  console.log(`Local fictional auth test account (${email}) already exists.`);
} else {
  console.error(`Failed to provision local test user (HTTP ${res.status}).`);
  process.exit(1);
}
