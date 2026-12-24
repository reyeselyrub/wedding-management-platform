import { describe, expect, it } from 'vitest';
import { resolveWorkerConfig, WorkerConfigError } from '../../config/env';

const VALID_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.local-test-anon-key-payload.sig';

describe('Worker server configuration validation (unit)', () => {
  it('accepts valid local configuration targeting loopback Supabase', () => {
    const cfg = resolveWorkerConfig({
      APP_ENV: 'local',
      SUPABASE_URL: 'http://127.0.0.1:54321/',
      SUPABASE_ANON_KEY: VALID_ANON_KEY,
      TRUSTED_ORIGINS: 'http://127.0.0.1:5173, http://localhost:5173',
      MAX_BODY_BYTES: '65536',
      RATE_LIMIT_MAX_REQUESTS: '30',
      RATE_LIMIT_WINDOW_MS: '30000',
      LOG_LEVEL: 'debug',
    });

    expect(cfg.appEnv).toBe('local');
    expect(cfg.supabaseUrl).toBe('http://127.0.0.1:54321');
    expect(cfg.supabaseServiceRoleKey).toBeNull();
    expect(cfg.trustedOrigins).toEqual(['http://127.0.0.1:5173', 'http://localhost:5173']);
    expect(cfg.maxBodyBytes).toBe(65536);
    expect(cfg.rateLimitMaxRequests).toBe(30);
    expect(cfg.rateLimitWindowMs).toBe(30000);
    expect(cfg.logLevel).toBe('debug');
  });

  it('accepts valid production configuration with https Supabase and https origins', () => {
    const cfg = resolveWorkerConfig({
      APP_ENV: 'production',
      SUPABASE_URL: 'https://project-ref.supabase.co',
      SUPABASE_ANON_KEY: VALID_ANON_KEY,
      TRUSTED_ORIGINS: 'https://wedding.example.com',
    });

    expect(cfg.appEnv).toBe('production');
    expect(cfg.supabaseUrl).toBe('https://project-ref.supabase.co');
    expect(cfg.trustedOrigins).toEqual(['https://wedding.example.com']);
  });

  it('fails closed when required configuration is missing', () => {
    expect(() => resolveWorkerConfig({})).toThrow(WorkerConfigError);
    try {
      resolveWorkerConfig({});
    } catch (err) {
      expect(err).toBeInstanceOf(WorkerConfigError);
      const issues = (err as WorkerConfigError).issues;
      expect(issues.some((i) => i.includes('APP_ENV'))).toBe(true);
      expect(issues.some((i) => i.includes('SUPABASE_URL'))).toBe(true);
      expect(issues.some((i) => i.includes('SUPABASE_ANON_KEY'))).toBe(true);
      expect(issues.some((i) => i.includes('TRUSTED_ORIGINS'))).toBe(true);
    }
  });

  it('rejects accidental hosted Supabase URLs during local or development mode', () => {
    for (const appEnv of ['local', 'development']) {
      expect(() =>
        resolveWorkerConfig({
          APP_ENV: appEnv,
          SUPABASE_URL: 'https://prod-project.supabase.co',
          SUPABASE_ANON_KEY: VALID_ANON_KEY,
          TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
        }),
      ).toThrow(WorkerConfigError);
    }
  });

  it('rejects insecure HTTP, loopback URLs, wildcard CORS origins, and placeholders in production', () => {
    const invalidCases = [
      {
        APP_ENV: 'production',
        SUPABASE_URL: 'http://prod-project.supabase.co',
        SUPABASE_ANON_KEY: VALID_ANON_KEY,
        TRUSTED_ORIGINS: 'https://wedding.example.com',
      },
      {
        APP_ENV: 'production',
        SUPABASE_URL: 'https://127.0.0.1:54321',
        SUPABASE_ANON_KEY: VALID_ANON_KEY,
        TRUSTED_ORIGINS: 'https://wedding.example.com',
      },
      {
        APP_ENV: 'production',
        SUPABASE_URL: 'https://prod-project.supabase.co',
        SUPABASE_ANON_KEY: 'REPLACE_WITH_LOCAL_SUPABASE_ANON_KEY',
        TRUSTED_ORIGINS: 'https://wedding.example.com',
      },
      {
        APP_ENV: 'production',
        SUPABASE_URL: 'https://prod-project.supabase.co',
        SUPABASE_ANON_KEY: VALID_ANON_KEY,
        TRUSTED_ORIGINS: '*',
      },
      {
        APP_ENV: 'local',
        SUPABASE_URL: 'http://127.0.0.1:54321',
        SUPABASE_ANON_KEY: VALID_ANON_KEY,
        TRUSTED_ORIGINS: 'http://127.0.0.1:5173/extra-path',
      },
      {
        APP_ENV: 'local',
        SUPABASE_URL: 'http://127.0.0.1:54321',
        SUPABASE_ANON_KEY: VALID_ANON_KEY,
        TRUSTED_ORIGINS: 'http://127.0.0.1:5173',
        MAX_BODY_BYTES: '999999999',
      },
    ];

    for (const bindings of invalidCases) {
      expect(() => resolveWorkerConfig(bindings)).toThrow(WorkerConfigError);
    }
  });
});
