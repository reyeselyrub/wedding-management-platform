/**
 * Runtime/application configuration (not wedding content).
 *
 * Security invariants:
 * - Environment mode is explicitly selected at build time via Vite env vars
 *   (`VITE_APP_MODE`, `VITE_DATA_SOURCE`, `VITE_API_BASE_URL`, `VITE_DEMO_MODE`).
 * - Never read from query parameters, localStorage, sessionStorage or cookies.
 * - Unknown, missing or contradictory production configuration ALWAYS fails
 *   closed (never falls back to demo mode, mock services or fictional data).
 */
export type AppMode = 'demo' | 'development' | 'production';
export type DataSource = 'mock' | 'api';

export interface RawAppEnv {
  readonly MODE?: string;
  readonly PROD?: boolean;
  readonly DEV?: boolean;
  readonly VITE_APP_MODE?: string;
  readonly VITE_DATA_SOURCE?: string;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_DEMO_MODE?: string;
}

export interface AppConfig {
  readonly mode: AppMode;
  readonly dataSource: DataSource;
  readonly apiBaseUrl: string;
  /** True ONLY in an explicitly configured demo build (`mode === 'demo' && dataSource === 'mock'`). */
  readonly demoMode: boolean;
  /** Non-null when environment configuration is invalid/incomplete; app fails closed. */
  readonly configError: string | null;
  readonly studio: { readonly name: string };
  /** Prefix for the per-tab envelope-opened UI flag in sessionStorage. */
  readonly envelopeSessionKey: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const VALID_MODES = new Set<string>(['demo', 'development', 'production']);
const VALID_DATA_SOURCES = new Set<string>(['mock', 'api']);
const VALID_BOOLEANS = new Set<string>(['true', 'false']);

const STUDIO = { name: 'Eva Coding Studio' } as const;
const ENVELOPE_SESSION_KEY = 'ai:envelope-opened';

function trim(v: string | undefined): string {
  return (v ?? '').trim();
}

function isSafeRelativeApiPath(value: string): boolean {
  // Allow same-origin paths like "/api/v1"; reject protocol-relative "//evil.com" and whitespace/control chars.
  return /^\/(?!\/)[^\s\\]*$/.test(value);
}

function validateApiBaseUrl(raw: string, mode: Exclude<AppMode, 'demo'>): string | null {
  if (!raw) {
    return `VITE_API_BASE_URL is required in ${mode} mode.`;
  }
  if (isSafeRelativeApiPath(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return `VITE_API_BASE_URL must be an absolute URL or a same-origin path starting with "/".`;
  }
  if (parsed.protocol === 'https:') return null;
  if (
    mode === 'development' &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
  ) {
    return null;
  }
  if (mode === 'production') {
    return 'VITE_API_BASE_URL must use https:// or a same-origin relative path in production mode.';
  }
  return 'VITE_API_BASE_URL must use https://, http://localhost, or a same-origin relative path in development mode.';
}

function failClosed(reason: string): AppConfig {
  return Object.freeze({
    mode: 'production',
    dataSource: 'api',
    apiBaseUrl: '',
    demoMode: false,
    configError: reason,
    studio: STUDIO,
    envelopeSessionKey: ENVELOPE_SESSION_KEY,
  });
}

/**
 * Pure, deterministic resolver for build-time Vite environment variables.
 * Any missing, unknown or contradictory setting resolves to a fail-closed
 * production/API configuration with `configError` populated — never demo mode.
 */
export function resolveAppConfig(env: RawAppEnv): AppConfig {
  const rawMode = trim(env.VITE_APP_MODE);
  const rawSource = trim(env.VITE_DATA_SOURCE);
  const rawDemo = trim(env.VITE_DEMO_MODE);
  const rawApiBaseUrl = trim(env.VITE_API_BASE_URL).replace(/\/+$/, '');
  const viteMode = trim(env.MODE);

  if (rawMode && !VALID_MODES.has(rawMode)) {
    return failClosed(`Invalid VITE_APP_MODE "${rawMode}". Expected "demo", "development", or "production".`);
  }
  if (rawSource && !VALID_DATA_SOURCES.has(rawSource)) {
    return failClosed(`Invalid VITE_DATA_SOURCE "${rawSource}". Expected "mock" or "api".`);
  }
  if (rawDemo && !VALID_BOOLEANS.has(rawDemo)) {
    return failClosed(`Invalid VITE_DEMO_MODE "${rawDemo}". Expected "true" or "false".`);
  }

  // Never allow demo mode inside a standard Vite production build (`vite build` without `--mode demo`).
  if (viteMode === 'production' && (rawMode === 'demo' || rawSource === 'mock' || rawDemo === 'true')) {
    return failClosed('Demo mode and mock data sources are strictly forbidden in production builds.');
  }

  if (!rawMode) {
    return failClosed('VITE_APP_MODE is not configured. Refusing to default to demo mode.');
  }

  const mode = rawMode as AppMode;

  if (mode === 'demo') {
    if (rawSource !== 'mock') {
      return failClosed('Demo mode requires VITE_DATA_SOURCE=mock.');
    }
    if (rawDemo !== 'true') {
      return failClosed('Demo mode requires VITE_DEMO_MODE=true.');
    }
    return Object.freeze({
      mode: 'demo',
      dataSource: 'mock',
      apiBaseUrl: '',
      demoMode: true,
      configError: null,
      studio: STUDIO,
      envelopeSessionKey: ENVELOPE_SESSION_KEY,
    });
  }

  // Both 'development' and 'production' require real API mode and forbid demo/mock fallbacks.
  if (rawSource === 'mock') {
    return failClosed(`VITE_DATA_SOURCE=mock is not permitted in ${mode} mode.`);
  }
  if (rawDemo === 'true') {
    return failClosed(`VITE_DEMO_MODE=true is not permitted in ${mode} mode.`);
  }
  if (rawSource && rawSource !== 'api') {
    return failClosed(`Invalid VITE_DATA_SOURCE "${rawSource}" for ${mode} mode.`);
  }

  const urlError = validateApiBaseUrl(rawApiBaseUrl, mode);
  if (urlError) {
    return Object.freeze({
      mode,
      dataSource: 'api',
      apiBaseUrl: '',
      demoMode: false,
      configError: urlError,
      studio: STUDIO,
      envelopeSessionKey: ENVELOPE_SESSION_KEY,
    });
  }

  return Object.freeze({
    mode,
    dataSource: 'api',
    apiBaseUrl: rawApiBaseUrl,
    demoMode: false,
    configError: null,
    studio: STUDIO,
    envelopeSessionKey: ENVELOPE_SESSION_KEY,
  });
}

/** Strict variant that throws `ConfigError` when configuration is invalid. */
export function validateAppConfig(env: RawAppEnv): AppConfig {
  const cfg = resolveAppConfig(env);
  if (cfg.configError) throw new ConfigError(cfg.configError);
  return cfg;
}

export const appConfig: AppConfig = resolveAppConfig(import.meta.env);
