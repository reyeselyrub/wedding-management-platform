import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Shared local-only Supabase port & endpoint discovery helper.
 *
 * Security invariants:
 * - Preserves standard local Supabase ports (`54321` API, `54324` Mailpit UI, `54325` Mailpit SMTP)
 *   as defaults whenever `supabase/config.jsonc` is absent or omits a field.
 * - Strictly validates all discovered URLs and ports: rejects non-loopback hosts
 *   (only `127.0.0.1`, `localhost`, `::1`, `[::1]`) and out-of-range TCP ports (`1024..65535`).
 */

export const DEFAULT_LOCAL_SUPABASE_PORTS = Object.freeze({
  api: 54321,
  db: 54322,
  shadowDb: 54320,
  studio: 54323,
  mailpitUi: 54324,
  mailpitSmtp: 54325,
  analytics: 54327,
  pooler: 54329,
});

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function assertValidLocalPort(raw, name) {
  const num = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isSafeInteger(num) || num < 1024 || num > 65535) {
    throw new Error(`Invalid local port for ${name}: expected integer 1024-65535.`);
  }
  return num;
}

export function assertLoopbackHttpUrl(rawUrl, label = 'endpoint') {
  const value = String(rawUrl ?? '').trim();
  if (!value) {
    throw new Error(`Missing required local ${label} URL.`);
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid URL for local ${label}: ${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol for local ${label}: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Local ${label} URL must not embed credentials.`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Refusing non-loopback host for local ${label}: ${parsed.hostname}`);
  }
  return parsed.origin;
}

/**
 * Strips `//` and `/* *\/` comments plus trailing commas from `supabase/config.jsonc`
 * safely without corrupting `http://` string literals.
 */
export function parseJsonc(rawText) {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < rawText.length) {
    const ch = rawText[i];
    const next = rawText[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < rawText.length && rawText[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < rawText.length && !(rawText[i] === '*' && rawText[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  const withoutTrailingCommas = out.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(withoutTrailingCommas);
}

/**
 * Reads configured local Supabase loopback ports from `supabase/config.jsonc`
 * (falling back to standard Supabase defaults when not overridden).
 */
export function resolveLocalSupabasePorts(rootDir = process.cwd()) {
  const configPath = join(rootDir, 'supabase', 'config.jsonc');
  if (!existsSync(configPath)) {
    return { ...DEFAULT_LOCAL_SUPABASE_PORTS };
  }

  const parsed = parseJsonc(readFileSync(configPath, 'utf8'));
  return {
    api: assertValidLocalPort(parsed?.api?.port ?? DEFAULT_LOCAL_SUPABASE_PORTS.api, 'api.port'),
    db: assertValidLocalPort(parsed?.db?.port ?? DEFAULT_LOCAL_SUPABASE_PORTS.db, 'db.port'),
    shadowDb: assertValidLocalPort(parsed?.db?.shadow_port ?? DEFAULT_LOCAL_SUPABASE_PORTS.shadowDb, 'db.shadow_port'),
    studio: assertValidLocalPort(parsed?.studio?.port ?? DEFAULT_LOCAL_SUPABASE_PORTS.studio, 'studio.port'),
    mailpitUi: assertValidLocalPort(
      parsed?.local_smtp?.port ?? parsed?.inbucket?.port ?? DEFAULT_LOCAL_SUPABASE_PORTS.mailpitUi,
      'local_smtp.port',
    ),
    mailpitSmtp: assertValidLocalPort(
      parsed?.local_smtp?.smtp_port ?? parsed?.inbucket?.smtp_port ?? DEFAULT_LOCAL_SUPABASE_PORTS.mailpitSmtp,
      'local_smtp.smtp_port',
    ),
    analytics: assertValidLocalPort(parsed?.analytics?.port ?? DEFAULT_LOCAL_SUPABASE_PORTS.analytics, 'analytics.port'),
    pooler: assertValidLocalPort(parsed?.db?.pooler?.port ?? DEFAULT_LOCAL_SUPABASE_PORTS.pooler, 'db.pooler.port'),
  };
}

/**
 * Resolves the local Supabase API URL from `.dev.vars` (`SUPABASE_URL=...`) when present,
 * otherwise from `supabase/config.jsonc` (`http://127.0.0.1:<api.port>`).
 * Strictly enforces loopback-only host validation.
 */
export function resolveLocalSupabaseApiUrl(rootDir = process.cwd()) {
  const devVarsPath = join(rootDir, '.dev.vars');
  if (existsSync(devVarsPath)) {
    const content = readFileSync(devVarsPath, 'utf8');
    const match = content.match(/^\s*SUPABASE_URL\s*=\s*(.+?)\s*$/m);
    if (match?.[1]) {
      return assertLoopbackHttpUrl(match[1], 'SUPABASE_URL (.dev.vars)');
    }
  }
  const ports = resolveLocalSupabasePorts(rootDir);
  return assertLoopbackHttpUrl(`http://127.0.0.1:${ports.api}`, 'Supabase API');
}
