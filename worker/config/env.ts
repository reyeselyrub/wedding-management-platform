import { z } from 'zod';
import {
  assertDisjointKeyRings,
  InvitationCryptoError,
  parseInvitationKeyRing,
  type InvitationKeyRing,
} from '../crypto/invitationCrypto';
import { parseSessionKeyRing, SessionCryptoError, type SessionKeyRing } from '../crypto/sessionCrypto';
import { Errors } from '../errors/apiError';

/**
 * Validated server-side configuration for the Cloudflare Worker BFF.
 *
 * Security invariants:
 * - Missing, malformed, or contradictory configuration fails closed (never falls back to demo).
 * - `local` and `development` environments strictly reject non-loopback `SUPABASE_URL`
 *   to prevent local development from accidentally targeting hosted production databases.
 * - `production` strictly requires `https://` for `SUPABASE_URL` and all `TRUSTED_ORIGINS`,
 *   forbids loopback URLs, forbids wildcard `*` origins, and forbids insecure local cookies.
 * - `SESSION_ENCRYPTION_KEYS` and `CSRF_SIGNING_SECRET` are strictly server-only; invalid or
 *   placeholder values fail closed immediately.
 */

export type WorkerAppEnv = 'local' | 'development' | 'production';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type EmailProviderMode = 'local_mailpit' | 'resend' | 'disabled';
export type EmailReplyToPolicy = 'wedding_contact' | 'studio_only' | 'none';

export interface WorkerBindings {
  APP_ENV?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  BFF_SESSION_DB_KEY?: string;
  GUEST_ACCESS_DB_KEY?: string;
  EMAIL_DISPATCH_DB_KEY?: string;
  EMAIL_PROVIDER?: string;
  RESEND_API_KEY?: string;
  RESEND_WEBHOOK_SECRET?: string;
  EMAIL_FROM_ADDRESS?: string;
  EMAIL_FROM_NAME?: string;
  EMAIL_REPLY_TO_POLICY?: string;
  EMAIL_DISPATCH_BATCH_SIZE?: string;
  EMAIL_DISPATCH_MAX_ATTEMPTS?: string;
  EMAIL_DISPATCH_LEASE_SECONDS?: string;
  MAILPIT_SMTP_HOST?: string;
  MAILPIT_SMTP_PORT?: string;
  SESSION_ENCRYPTION_KEYS?: string;
  SESSION_ENCRYPTION_CURRENT_KEY_VERSION?: string;
  INVITATION_ENCRYPTION_KEYS?: string;
  INVITATION_ENCRYPTION_CURRENT_KEY_VERSION?: string;
  PUBLIC_APP_ORIGIN?: string;
  INVITATION_DEFAULT_VALIDITY_DAYS?: string;
  GUEST_SESSION_TTL_SECONDS?: string;
  CSRF_SIGNING_SECRET?: string;
  SESSION_IDLE_TIMEOUT_SECONDS?: string;
  SESSION_ABSOLUTE_LIFETIME_SECONDS?: string;
  SESSION_REFRESH_LEASE_SECONDS?: string;
  SESSION_MAX_ACTIVE_PER_USER?: string;
  ALLOW_INSECURE_LOCAL_COOKIES?: string;
  TRUSTED_ORIGINS?: string;
  MAX_BODY_BYTES?: string;
  RATE_LIMIT_MAX_REQUESTS?: string;
  RATE_LIMIT_WINDOW_MS?: string;
  LOGIN_RATE_LIMIT_MAX_ATTEMPTS?: string;
  LOGIN_RATE_LIMIT_WINDOW_MS?: string;
  LOG_LEVEL?: string;
}

export interface WorkerConfig {
  readonly appEnv: WorkerAppEnv;
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
  readonly supabaseServiceRoleKey: string | null;
  readonly bffSessionDbKey: string | null;
  readonly guestAccessDbKey: string | null;
  readonly emailDispatchDbKey: string | null;
  readonly emailProvider: EmailProviderMode;
  readonly resendApiKey: string | null;
  readonly resendWebhookSecret: string | null;
  readonly emailFromAddress: string;
  readonly emailFromName: string;
  readonly emailReplyToPolicy: EmailReplyToPolicy;
  readonly emailDispatchBatchSize: number;
  readonly emailDispatchMaxAttempts: number;
  readonly emailDispatchLeaseSeconds: number;
  readonly mailpitSmtpHost: string;
  readonly mailpitSmtpPort: number;
  readonly sessionKeyRing: SessionKeyRing | null;
  readonly invitationKeyRing: InvitationKeyRing | null;
  readonly publicAppOrigin: string | null;
  readonly invitationDefaultValidityDays: number;
  readonly guestSessionTtlSeconds: number;
  readonly csrfSigningSecret: string | null;
  readonly sessionIdleTimeoutSeconds: number;
  readonly sessionAbsoluteLifetimeSeconds: number;
  readonly sessionRefreshLeaseSeconds: number;
  readonly sessionMaxActivePerUser: number;
  readonly trustedOrigins: readonly string[];
  readonly maxBodyBytes: number;
  readonly rateLimitMaxRequests: number;
  readonly rateLimitWindowMs: number;
  readonly loginRateLimitMaxAttempts: number;
  readonly loginRateLimitWindowMs: number;
  readonly logLevel: LogLevel;
}

export interface AuthReadyWorkerConfig extends WorkerConfig {
  readonly bffSessionDbKey: string;
  readonly sessionKeyRing: SessionKeyRing;
  readonly csrfSigningSecret: string;
}

export interface InvitationReadyWorkerConfig extends WorkerConfig {
  readonly invitationKeyRing: InvitationKeyRing;
  readonly publicAppOrigin: string;
}

export interface GuestAccessReadyWorkerConfig extends WorkerConfig {
  readonly guestAccessDbKey: string;
}

export interface EmailDispatchReadyWorkerConfig extends WorkerConfig {
  readonly emailDispatchDbKey: string;
}

export class WorkerConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid Worker configuration (${issues.length} issue${issues.length === 1 ? '' : 's'}).`);
    this.name = 'WorkerConfigError';
    this.issues = issues;
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const PLACEHOLDER_PATTERN = /^(replace|your[-_]|changeme|example|todo|xxx)/i;

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
  issues: string[],
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    issues.push(`${name} must be an integer between ${min} and ${max}.`);
    return fallback;
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    issues.push(`${name} must be an integer between ${min} and ${max}.`);
    return fallback;
  }
  return value;
}

const appEnvSchema = z.enum(['local', 'development', 'production']);
const logLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);
const emailProviderSchema = z.enum(['local_mailpit', 'resend', 'disabled']);
const emailReplyToPolicySchema = z.enum(['wedding_contact', 'studio_only', 'none']);
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOCAL_SENDER_DOMAINS = ['.local', '.test', '.invalid', 'localhost', 'example.com', 'example.org', 'example.net'];

function validateSupabaseUrl(raw: string | undefined, appEnv: WorkerAppEnv, issues: string[]): string {
  const value = (raw ?? '').trim().replace(/\/+$/, '');
  if (!value) {
    issues.push('SUPABASE_URL is required.');
    return '';
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    issues.push('SUPABASE_URL must be a valid URL.');
    return '';
  }

  if (parsed.username || parsed.password) {
    issues.push('SUPABASE_URL must not embed credentials in the URL.');
    return '';
  }

  if (appEnv === 'production') {
    if (parsed.protocol !== 'https:') {
      issues.push('SUPABASE_URL must use https:// in production.');
      return '';
    }
    if (isLoopbackHostname(parsed.hostname)) {
      issues.push('SUPABASE_URL must not target a loopback address in production.');
      return '';
    }
  } else {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      issues.push('SUPABASE_URL must use http:// or https://.');
      return '';
    }
    if (!isLoopbackHostname(parsed.hostname)) {
      issues.push(
        `SUPABASE_URL must target a loopback address (127.0.0.1, localhost, or [::1]) in ${appEnv} mode to prevent accidental connections to hosted databases.`,
      );
      return '';
    }
  }

  return parsed.origin;
}

function validateSecret(
  raw: string | undefined,
  name: string,
  required: boolean,
  minLength: number,
  issues: string[],
): string | null {
  const value = (raw ?? '').trim();
  if (!value) {
    if (required) issues.push(`${name} is required.`);
    return null;
  }
  if (value.length < minLength || PLACEHOLDER_PATTERN.test(value)) {
    issues.push(`${name} appears invalid or contains an unreplaced placeholder.`);
    return null;
  }
  return value;
}

function validateTrustedOrigins(raw: string | undefined, appEnv: WorkerAppEnv, issues: string[]): string[] {
  const value = (raw ?? '').trim();
  if (!value) {
    issues.push('TRUSTED_ORIGINS is required.');
    return [];
  }

  const origins: string[] = [];
  for (const part of value.split(',')) {
    const candidate = part.trim();
    if (!candidate) continue;
    if (candidate === '*') {
      issues.push('TRUSTED_ORIGINS must never contain wildcard "*".');
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      issues.push('TRUSTED_ORIGINS contains an invalid URL entry.');
      continue;
    }
    if (parsed.origin !== candidate.replace(/\/+$/, '') || (parsed.pathname !== '/' && parsed.pathname !== '')) {
      issues.push('TRUSTED_ORIGINS entries must be bare origins without paths or query strings.');
      continue;
    }
    if (appEnv === 'production' && (parsed.protocol !== 'https:' || isLoopbackHostname(parsed.hostname))) {
      issues.push('TRUSTED_ORIGINS in production must use https:// and non-loopback hosts.');
      continue;
    }
    if (appEnv !== 'production' && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      issues.push('TRUSTED_ORIGINS entries must use http:// or https://.');
      continue;
    }
    origins.push(parsed.origin);
  }

  if (origins.length === 0) {
    issues.push('TRUSTED_ORIGINS must contain at least one valid origin.');
  }

  return Array.from(new Set(origins));
}

export function resolveWorkerConfig(bindings: WorkerBindings): WorkerConfig {
  const issues: string[] = [];

  const envResult = appEnvSchema.safeParse((bindings.APP_ENV ?? '').trim());
  if (!envResult.success) {
    issues.push('APP_ENV must be explicitly set to "local", "development", or "production".');
  }
  const appEnv: WorkerAppEnv = envResult.success ? envResult.data : 'production';

  const insecureCookiesFlag = (bindings.ALLOW_INSECURE_LOCAL_COOKIES ?? '').trim().toLowerCase();
  if (insecureCookiesFlag && insecureCookiesFlag !== 'true' && insecureCookiesFlag !== 'false') {
    issues.push('ALLOW_INSECURE_LOCAL_COOKIES must be "true" or "false".');
  }
  if (appEnv === 'production' && insecureCookiesFlag === 'true') {
    issues.push('ALLOW_INSECURE_LOCAL_COOKIES=true is strictly forbidden in production.');
  }

  const logLevelRaw = (bindings.LOG_LEVEL ?? '').trim();
  let logLevel: LogLevel = 'info';
  if (logLevelRaw) {
    const logResult = logLevelSchema.safeParse(logLevelRaw);
    if (logResult.success) {
      logLevel = logResult.data;
    } else {
      issues.push('LOG_LEVEL must be one of "debug", "info", "warn", or "error".');
    }
  }

  const supabaseUrl = validateSupabaseUrl(bindings.SUPABASE_URL, appEnv, issues);
  const supabaseAnonKey = validateSecret(bindings.SUPABASE_ANON_KEY, 'SUPABASE_ANON_KEY', true, 20, issues) ?? '';
  const supabaseServiceRoleKey = validateSecret(
    bindings.SUPABASE_SERVICE_ROLE_KEY,
    'SUPABASE_SERVICE_ROLE_KEY',
    false,
    20,
    issues,
  );
  const bffSessionDbKey = validateSecret(bindings.BFF_SESSION_DB_KEY, 'BFF_SESSION_DB_KEY', false, 20, issues);
  const guestAccessDbKey = validateSecret(bindings.GUEST_ACCESS_DB_KEY, 'GUEST_ACCESS_DB_KEY', false, 20, issues);
  const emailDispatchDbKey = validateSecret(bindings.EMAIL_DISPATCH_DB_KEY, 'EMAIL_DISPATCH_DB_KEY', false, 20, issues);
  const csrfSigningSecret = validateSecret(bindings.CSRF_SIGNING_SECRET, 'CSRF_SIGNING_SECRET', false, 32, issues);

  // Email provider & fail-closed sender configuration (Phase 7A)
  const rawEmailProvider = (bindings.EMAIL_PROVIDER ?? '').trim();
  let emailProvider: EmailProviderMode = appEnv === 'production' ? 'disabled' : 'local_mailpit';
  if (rawEmailProvider) {
    const provResult = emailProviderSchema.safeParse(rawEmailProvider);
    if (provResult.success) {
      emailProvider = provResult.data;
    } else {
      issues.push('EMAIL_PROVIDER must be one of "local_mailpit", "resend", or "disabled".');
    }
  }
  if (appEnv === 'production' && emailProvider === 'local_mailpit') {
    issues.push('EMAIL_PROVIDER=local_mailpit is strictly forbidden in production.');
  }
  if (appEnv !== 'production' && emailProvider === 'resend') {
    issues.push('EMAIL_PROVIDER=resend is forbidden in local/development mode to prevent accidental external email sends.');
  }

  const resendApiKey = validateSecret(bindings.RESEND_API_KEY, 'RESEND_API_KEY', emailProvider === 'resend', 24, issues);
  if (resendApiKey && !resendApiKey.startsWith('re_')) {
    issues.push('RESEND_API_KEY must use the official Resend "re_" key prefix.');
  }
  const resendWebhookSecret = validateSecret(
    bindings.RESEND_WEBHOOK_SECRET,
    'RESEND_WEBHOOK_SECRET',
    emailProvider === 'resend',
    24,
    issues,
  );
  if (resendWebhookSecret && !resendWebhookSecret.startsWith('whsec_')) {
    issues.push('RESEND_WEBHOOK_SECRET must use the Svix/Resend "whsec_" prefix.');
  }

  const rawFromAddr = (bindings.EMAIL_FROM_ADDRESS ?? '').trim();
  const emailFromAddress = rawFromAddr || (appEnv === 'production' ? '' : 'no-reply@local.wedding-studio.test');
  if (emailProvider === 'resend' && !emailFromAddress) {
    issues.push('EMAIL_FROM_ADDRESS is required when EMAIL_PROVIDER=resend.');
  } else if (emailFromAddress) {
    if (!SIMPLE_EMAIL_RE.test(emailFromAddress) || /[\r\n]/.test(emailFromAddress)) {
      issues.push('EMAIL_FROM_ADDRESS must be a valid single email address without line breaks.');
    } else if (appEnv === 'production') {
      const domain = emailFromAddress.split('@')[1]?.toLowerCase() ?? '';
      if (LOCAL_SENDER_DOMAINS.some((suffix) => domain === suffix.replace(/^\./, '') || domain.endsWith(suffix))) {
        issues.push('EMAIL_FROM_ADDRESS in production cannot use a local/reserved development domain.');
      }
    }
  }

  const emailFromName = (bindings.EMAIL_FROM_NAME ?? 'Wedding Studio').replace(/[\r\n]+/g, ' ').trim().slice(0, 80) || 'Wedding Studio';

  const rawReplyPolicy = (bindings.EMAIL_REPLY_TO_POLICY ?? '').trim();
  let emailReplyToPolicy: EmailReplyToPolicy = 'wedding_contact';
  if (rawReplyPolicy) {
    const rPol = emailReplyToPolicySchema.safeParse(rawReplyPolicy);
    if (rPol.success) emailReplyToPolicy = rPol.data;
    else issues.push('EMAIL_REPLY_TO_POLICY must be "wedding_contact", "studio_only", or "none".');
  }

  const emailDispatchBatchSize = parsePositiveInt(bindings.EMAIL_DISPATCH_BATCH_SIZE, 10, 1, 50, 'EMAIL_DISPATCH_BATCH_SIZE', issues);
  const emailDispatchMaxAttempts = parsePositiveInt(bindings.EMAIL_DISPATCH_MAX_ATTEMPTS, 5, 1, 10, 'EMAIL_DISPATCH_MAX_ATTEMPTS', issues);
  const emailDispatchLeaseSeconds = parsePositiveInt(bindings.EMAIL_DISPATCH_LEASE_SECONDS, 60, 10, 300, 'EMAIL_DISPATCH_LEASE_SECONDS', issues);

  const mailpitSmtpHost = (bindings.MAILPIT_SMTP_HOST ?? '127.0.0.1').trim();
  if (!isLoopbackHostname(mailpitSmtpHost)) {
    issues.push('MAILPIT_SMTP_HOST must strictly target a loopback address (127.0.0.1, localhost, or [::1]).');
  }
  const mailpitSmtpPort = parsePositiveInt(bindings.MAILPIT_SMTP_PORT, 54325, 1024, 65535, 'MAILPIT_SMTP_PORT', issues);

  let sessionKeyRing: SessionKeyRing | null = null;
  if (bindings.SESSION_ENCRYPTION_KEYS !== undefined && bindings.SESSION_ENCRYPTION_KEYS.trim() !== '') {
    try {
      sessionKeyRing = parseSessionKeyRing(
        bindings.SESSION_ENCRYPTION_KEYS,
        bindings.SESSION_ENCRYPTION_CURRENT_KEY_VERSION,
      );
    } catch (err) {
      issues.push(err instanceof SessionCryptoError ? err.message : 'SESSION_ENCRYPTION_KEYS is invalid.');
    }
  } else if (
    bindings.SESSION_ENCRYPTION_CURRENT_KEY_VERSION !== undefined &&
    bindings.SESSION_ENCRYPTION_CURRENT_KEY_VERSION.trim() !== ''
  ) {
    issues.push('SESSION_ENCRYPTION_KEYS is required when SESSION_ENCRYPTION_CURRENT_KEY_VERSION is set.');
  }

  let invitationKeyRing: InvitationKeyRing | null = null;
  if (bindings.INVITATION_ENCRYPTION_KEYS !== undefined && bindings.INVITATION_ENCRYPTION_KEYS.trim() !== '') {
    try {
      invitationKeyRing = parseInvitationKeyRing(
        bindings.INVITATION_ENCRYPTION_KEYS,
        bindings.INVITATION_ENCRYPTION_CURRENT_KEY_VERSION,
      );
    } catch (err) {
      issues.push(err instanceof InvitationCryptoError ? err.message : 'INVITATION_ENCRYPTION_KEYS is invalid.');
    }
  } else if (
    bindings.INVITATION_ENCRYPTION_CURRENT_KEY_VERSION !== undefined &&
    bindings.INVITATION_ENCRYPTION_CURRENT_KEY_VERSION.trim() !== ''
  ) {
    issues.push('INVITATION_ENCRYPTION_KEYS is required when INVITATION_ENCRYPTION_CURRENT_KEY_VERSION is set.');
  }

  try {
    assertDisjointKeyRings(sessionKeyRing, invitationKeyRing);
  } catch (err) {
    issues.push(
      err instanceof InvitationCryptoError
        ? err.message
        : 'INVITATION_ENCRYPTION_KEYS must be disjoint from SESSION_ENCRYPTION_KEYS.',
    );
  }

  const trustedOrigins = validateTrustedOrigins(bindings.TRUSTED_ORIGINS, appEnv, issues);

  let publicAppOrigin: string | null = null;
  const rawPublicOrigin = (bindings.PUBLIC_APP_ORIGIN ?? '').trim();
  if (rawPublicOrigin) {
    try {
      const parsed = new URL(rawPublicOrigin);
      if (parsed.origin !== rawPublicOrigin.replace(/\/+$/, '') || (parsed.pathname !== '/' && parsed.pathname !== '')) {
        issues.push('PUBLIC_APP_ORIGIN must be a bare origin without paths or query strings.');
      } else if (appEnv === 'production' && (parsed.protocol !== 'https:' || isLoopbackHostname(parsed.hostname))) {
        issues.push('PUBLIC_APP_ORIGIN in production must use https:// and a non-loopback host.');
      } else if (appEnv !== 'production' && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        issues.push('PUBLIC_APP_ORIGIN must use http:// or https://.');
      } else {
        publicAppOrigin = parsed.origin;
      }
    } catch {
      issues.push('PUBLIC_APP_ORIGIN must be a valid URL origin.');
    }
  } else if (trustedOrigins.length > 0) {
    publicAppOrigin = trustedOrigins[0] ?? null;
  }

  const invitationDefaultValidityDays = parsePositiveInt(
    bindings.INVITATION_DEFAULT_VALIDITY_DAYS,
    180,
    7,
    730,
    'INVITATION_DEFAULT_VALIDITY_DAYS',
    issues,
  );
  const guestSessionTtlSeconds = parsePositiveInt(
    bindings.GUEST_SESSION_TTL_SECONDS,
    604_800,
    300,
    2_592_000,
    'GUEST_SESSION_TTL_SECONDS',
    issues,
  );

  const maxBodyBytes = parsePositiveInt(bindings.MAX_BODY_BYTES, 131_072, 1024, 2_097_152, 'MAX_BODY_BYTES', issues);
  const rateLimitMaxRequests = parsePositiveInt(
    bindings.RATE_LIMIT_MAX_REQUESTS,
    60,
    1,
    10_000,
    'RATE_LIMIT_MAX_REQUESTS',
    issues,
  );
  const rateLimitWindowMs = parsePositiveInt(
    bindings.RATE_LIMIT_WINDOW_MS,
    60_000,
    1000,
    3_600_000,
    'RATE_LIMIT_WINDOW_MS',
    issues,
  );
  const loginRateLimitMaxAttempts = parsePositiveInt(
    bindings.LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
    10,
    1,
    500,
    'LOGIN_RATE_LIMIT_MAX_ATTEMPTS',
    issues,
  );
  const loginRateLimitWindowMs = parsePositiveInt(
    bindings.LOGIN_RATE_LIMIT_WINDOW_MS,
    900_000,
    1000,
    3_600_000,
    'LOGIN_RATE_LIMIT_WINDOW_MS',
    issues,
  );

  // Conservative application defaults: 30-minute idle timeout, 12-hour absolute lifetime.
  const sessionIdleTimeoutSeconds = parsePositiveInt(
    bindings.SESSION_IDLE_TIMEOUT_SECONDS,
    1800,
    60,
    86_400,
    'SESSION_IDLE_TIMEOUT_SECONDS',
    issues,
  );
  const sessionAbsoluteLifetimeSeconds = parsePositiveInt(
    bindings.SESSION_ABSOLUTE_LIFETIME_SECONDS,
    43_200,
    300,
    604_800,
    'SESSION_ABSOLUTE_LIFETIME_SECONDS',
    issues,
  );
  if (sessionAbsoluteLifetimeSeconds < sessionIdleTimeoutSeconds) {
    issues.push('SESSION_ABSOLUTE_LIFETIME_SECONDS must be greater than or equal to SESSION_IDLE_TIMEOUT_SECONDS.');
  }
  const sessionRefreshLeaseSeconds = parsePositiveInt(
    bindings.SESSION_REFRESH_LEASE_SECONDS,
    15,
    3,
    60,
    'SESSION_REFRESH_LEASE_SECONDS',
    issues,
  );
  const sessionMaxActivePerUser = parsePositiveInt(
    bindings.SESSION_MAX_ACTIVE_PER_USER,
    10,
    1,
    50,
    'SESSION_MAX_ACTIVE_PER_USER',
    issues,
  );

  if (issues.length > 0) {
    throw new WorkerConfigError(issues);
  }

  return Object.freeze({
    appEnv,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    bffSessionDbKey,
    guestAccessDbKey,
    emailDispatchDbKey,
    emailProvider,
    resendApiKey,
    resendWebhookSecret,
    emailFromAddress,
    emailFromName,
    emailReplyToPolicy,
    emailDispatchBatchSize,
    emailDispatchMaxAttempts,
    emailDispatchLeaseSeconds,
    mailpitSmtpHost,
    mailpitSmtpPort,
    sessionKeyRing,
    invitationKeyRing,
    publicAppOrigin,
    invitationDefaultValidityDays,
    guestSessionTtlSeconds,
    csrfSigningSecret,
    sessionIdleTimeoutSeconds,
    sessionAbsoluteLifetimeSeconds,
    sessionRefreshLeaseSeconds,
    sessionMaxActivePerUser,
    trustedOrigins: Object.freeze(trustedOrigins),
    maxBodyBytes,
    rateLimitMaxRequests,
    rateLimitWindowMs,
    loginRateLimitMaxAttempts,
    loginRateLimitWindowMs,
    logLevel,
  });
}

/**
 * Ensures server-side authentication secrets (`SESSION_ENCRYPTION_KEYS`,
 * `CSRF_SIGNING_SECRET`, `BFF_SESSION_DB_KEY`) are validly configured before
 * handling authentication or session endpoints. Fails closed with `503 NOT_CONFIGURED`.
 */
export function requireAuthConfig(config: WorkerConfig | null): AuthReadyWorkerConfig {
  if (!config || !config.sessionKeyRing || !config.csrfSigningSecret || !config.bffSessionDbKey) {
    throw Errors.notConfigured('Authentication service is not fully configured for this environment.');
  }
  return config as AuthReadyWorkerConfig;
}

/**
 * Ensures dedicated invitation encryption keys (`INVITATION_ENCRYPTION_KEYS`) and
 * trusted `PUBLIC_APP_ORIGIN` are configured before generating, rotating, or retrieving links.
 */
export function requireInvitationConfig(config: WorkerConfig | null): InvitationReadyWorkerConfig {
  if (!config || !config.invitationKeyRing || !config.publicAppOrigin) {
    throw Errors.notConfigured('Invitation encryption service is not fully configured for this environment.');
  }
  return config as InvitationReadyWorkerConfig;
}

/**
 * Ensures narrowly scoped guest-access database credentials (`GUEST_ACCESS_DB_KEY`)
 * are configured before verifying invitations or validating guest sessions.
 */
export function requireGuestAccessConfig(config: WorkerConfig | null): GuestAccessReadyWorkerConfig {
  if (!config || !config.guestAccessDbKey) {
    throw Errors.notConfigured('Guest invitation access service is not fully configured for this environment.');
  }
  return config as GuestAccessReadyWorkerConfig;
}

/**
 * Ensures narrowly scoped outbox-dispatch database credentials (`EMAIL_DISPATCH_DB_KEY`)
 * are configured before claiming outbox jobs or processing signed provider webhooks.
 */
export function requireEmailDispatchConfig(config: WorkerConfig | null): EmailDispatchReadyWorkerConfig {
  if (!config || !config.emailDispatchDbKey) {
    throw Errors.notConfigured('Email dispatch service is not fully configured for this environment.');
  }
  return config as EmailDispatchReadyWorkerConfig;
}
