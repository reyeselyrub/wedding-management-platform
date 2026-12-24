import { createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertLoopbackHttpUrl, resolveLocalSupabasePorts } from './local-supabase-config.mjs';

/**
 * Generates isolated local development configuration (`.dev.vars` and
 * `.env.development.local`, both gitignored) for Phase 3A authentication
 * development without ever printing secret keys or JWTs to stdout.
 *
 * Security guards:
 * - Strictly verifies local Supabase `API_URL` is a loopback address (`127.0.0.1` / `localhost`).
 * - Generates fresh 256-bit CSPRNG `SESSION_ENCRYPTION_KEYS` and `CSRF_SIGNING_SECRET`.
 * - Signs a local-only JWT for the narrowly scoped PostgreSQL role `bff_session_manager`.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function base64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function signLocalHs256Jwt(payload, secret) {
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64Url(JSON.stringify(payload));
  const sig = base64Url(createHmac('sha256', secret).update(`${header}.${body}`).digest());
  return `${header}.${body}.${sig}`;
}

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
  if (start === -1) {
    throw new Error('Could not read local Supabase status. Run `npm run db:start` first.');
  }
  return JSON.parse(stdout.slice(start));
}

const status = readLocalSupabaseStatus();
const apiUrl = String(status.API_URL ?? '').trim();
const anonKey = String(status.ANON_KEY ?? '').trim();
const serviceRoleKey = String(status.SERVICE_ROLE_KEY ?? '').trim();
const jwtSecret = String(status.JWT_SECRET ?? '').trim();

if (!apiUrl || !anonKey || !jwtSecret) {
  console.error('Local Supabase is not running or missing expected local status fields. Run `npm run db:start` first.');
  process.exit(1);
}

const validatedApiUrl = assertLoopbackHttpUrl(apiUrl, 'Supabase API_URL');
const localPorts = resolveLocalSupabasePorts(process.cwd());

const nowSec = Math.floor(Date.now() / 1000);
const bffSessionManagerJwt = signLocalHs256Jwt(
  {
    iss: 'supabase-demo',
    role: 'bff_session_manager',
    iat: nowSec,
    exp: nowSec + 60 * 60 * 24 * 365,
  },
  jwtSecret,
);

const guestAccessManagerJwt = signLocalHs256Jwt(
  {
    iss: 'supabase-demo',
    role: 'guest_access_manager',
    iat: nowSec,
    exp: nowSec + 60 * 60 * 24 * 365,
  },
  jwtSecret,
);

const emailDispatchManagerJwt = signLocalHs256Jwt(
  {
    iss: 'supabase-demo',
    role: 'email_dispatch_manager',
    iat: nowSec,
    exp: nowSec + 60 * 60 * 24 * 365,
  },
  jwtSecret,
);

const localWebhookSecret = `whsec_${randomBytes(24).toString('base64')}`;

const sessionAesKeyB64 = randomBytes(32).toString('base64');
const invitationAesKeyB64 = randomBytes(32).toString('base64');
const csrfSecret = randomBytes(32).toString('base64url');

const devVarsContent = [
  '# Auto-generated local-only Worker secrets (gitignored). Do not commit.',
  'APP_ENV=local',
  `SUPABASE_URL=${validatedApiUrl}`,
  `SUPABASE_ANON_KEY=${anonKey}`,
  ...(serviceRoleKey ? [`SUPABASE_SERVICE_ROLE_KEY=${serviceRoleKey}`] : []),
  `BFF_SESSION_DB_KEY=${bffSessionManagerJwt}`,
  `GUEST_ACCESS_DB_KEY=${guestAccessManagerJwt}`,
  `EMAIL_DISPATCH_DB_KEY=${emailDispatchManagerJwt}`,
  'EMAIL_PROVIDER=local_mailpit',
  'EMAIL_FROM_ADDRESS=no-reply@local.wedding-studio.test',
  'EMAIL_FROM_NAME=Wedding Studio',
  'EMAIL_REPLY_TO_POLICY=wedding_contact',
  `RESEND_WEBHOOK_SECRET=${localWebhookSecret}`,
  'MAILPIT_SMTP_HOST=127.0.0.1',
  `MAILPIT_SMTP_PORT=${localPorts.mailpitSmtp}`,
  `SESSION_ENCRYPTION_KEYS=1:${sessionAesKeyB64}`,
  'SESSION_ENCRYPTION_CURRENT_KEY_VERSION=1',
  `INVITATION_ENCRYPTION_KEYS=1:${invitationAesKeyB64}`,
  'INVITATION_ENCRYPTION_CURRENT_KEY_VERSION=1',
  'PUBLIC_APP_ORIGIN=http://127.0.0.1:5173',
  'INVITATION_DEFAULT_VALIDITY_DAYS=180',
  'GUEST_SESSION_TTL_SECONDS=604800',
  `CSRF_SIGNING_SECRET=${csrfSecret}`,
  'SESSION_IDLE_TIMEOUT_SECONDS=1800',
  'SESSION_ABSOLUTE_LIFETIME_SECONDS=43200',
  'SESSION_REFRESH_LEASE_SECONDS=15',
  'SESSION_MAX_ACTIVE_PER_USER=10',
  'TRUSTED_ORIGINS=http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5175,http://localhost:5175',
  'MAX_BODY_BYTES=131072',
  'RATE_LIMIT_MAX_REQUESTS=60',
  'RATE_LIMIT_WINDOW_MS=60000',
  'LOGIN_RATE_LIMIT_MAX_ATTEMPTS=10',
  'LOGIN_RATE_LIMIT_WINDOW_MS=900000',
  'LOG_LEVEL=info',
  '',
].join('\n');

const envDevContent = [
  '# Local API-backed frontend dev configuration (gitignored). Do not commit.',
  'VITE_APP_MODE=development',
  'VITE_DATA_SOURCE=api',
  'VITE_API_BASE_URL=/api/v1',
  'VITE_DEMO_MODE=false',
  '',
].join('\n');

const forceOverwrite = process.argv.includes('--force');
const devVarsPath = join(process.cwd(), '.dev.vars');
const envDevPath = join(process.cwd(), '.env.development.local');
const existingFiles = [devVarsPath, envDevPath].filter((p) => existsSync(p));
if (existingFiles.length > 0 && !forceOverwrite) {
  console.error(
    `Refusing to silently overwrite existing local configuration (${existingFiles.map((p) => p.split(/[\\/]/).pop()).join(', ')}). Pass --force to regenerate.`,
  );
  process.exit(1);
}

writeFileSync(devVarsPath, devVarsContent, { encoding: 'utf8', mode: 0o600 });
writeFileSync(envDevPath, envDevContent, { encoding: 'utf8', mode: 0o600 });

console.log('Generated gitignored local files: .dev.vars and .env.development.local (secrets redacted from output).');
