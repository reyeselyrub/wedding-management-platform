import { describe, expect, it } from 'vitest';
import { ConfigError, resolveAppConfig, validateAppConfig } from '@/config/app.config';

describe('Environment configuration (fail-closed)', () => {
  it('accepts explicit demo mode when all demo flags match', () => {
    const cfg = validateAppConfig({
      MODE: 'demo',
      VITE_APP_MODE: 'demo',
      VITE_DATA_SOURCE: 'mock',
      VITE_DEMO_MODE: 'true',
    });
    expect(cfg.mode).toBe('demo');
    expect(cfg.dataSource).toBe('mock');
    expect(cfg.demoMode).toBe(true);
    expect(cfg.configError).toBeNull();
  });

  it('accepts explicit development mode with localhost API URL', () => {
    const cfg = validateAppConfig({
      MODE: 'development',
      VITE_APP_MODE: 'development',
      VITE_DATA_SOURCE: 'api',
      VITE_API_BASE_URL: 'http://localhost:8787/api/v1',
      VITE_DEMO_MODE: 'false',
    });
    expect(cfg.mode).toBe('development');
    expect(cfg.dataSource).toBe('api');
    expect(cfg.apiBaseUrl).toBe('http://localhost:8787/api/v1');
    expect(cfg.demoMode).toBe(false);
    expect(cfg.configError).toBeNull();
  });

  it('accepts explicit production mode with https or relative same-origin API base URL', () => {
    const httpsCfg = validateAppConfig({
      MODE: 'production',
      VITE_APP_MODE: 'production',
      VITE_DATA_SOURCE: 'api',
      VITE_API_BASE_URL: 'https://api.example.com/v1/',
      VITE_DEMO_MODE: 'false',
    });
    expect(httpsCfg.mode).toBe('production');
    expect(httpsCfg.dataSource).toBe('api');
    expect(httpsCfg.apiBaseUrl).toBe('https://api.example.com/v1');
    expect(httpsCfg.demoMode).toBe(false);

    const relCfg = validateAppConfig({
      MODE: 'production',
      VITE_APP_MODE: 'production',
      VITE_DATA_SOURCE: 'api',
      VITE_API_BASE_URL: '/api/v1',
      VITE_DEMO_MODE: 'false',
    });
    expect(relCfg.apiBaseUrl).toBe('/api/v1');
    expect(relCfg.demoMode).toBe(false);
  });

  it('fails closed when environment variables are completely missing (never defaults to demo)', () => {
    const cfg = resolveAppConfig({});
    expect(cfg.mode).toBe('production');
    expect(cfg.dataSource).toBe('api');
    expect(cfg.demoMode).toBe(false);
    expect(cfg.configError).toMatch(/VITE_APP_MODE/);
    expect(() => validateAppConfig({})).toThrow(ConfigError);
  });

  it('fails closed when VITE_API_BASE_URL is missing in production or development', () => {
    const prod = resolveAppConfig({
      MODE: 'production',
      VITE_APP_MODE: 'production',
      VITE_DATA_SOURCE: 'api',
      VITE_DEMO_MODE: 'false',
    });
    expect(prod.demoMode).toBe(false);
    expect(prod.configError).toMatch(/VITE_API_BASE_URL is required/);

    const dev = resolveAppConfig({
      MODE: 'development',
      VITE_APP_MODE: 'development',
      VITE_DATA_SOURCE: 'api',
      VITE_DEMO_MODE: 'false',
    });
    expect(dev.demoMode).toBe(false);
    expect(dev.configError).toMatch(/VITE_API_BASE_URL is required/);
  });

  it('rejects unknown or invalid environment values', () => {
    expect(resolveAppConfig({ VITE_APP_MODE: 'staging-unknown' }).configError).toMatch(/Invalid VITE_APP_MODE/);
    expect(resolveAppConfig({ VITE_APP_MODE: 'production', VITE_DATA_SOURCE: 'sqlite' }).configError).toMatch(/Invalid VITE_DATA_SOURCE/);
    expect(resolveAppConfig({ VITE_APP_MODE: 'production', VITE_DEMO_MODE: 'yes' }).configError).toMatch(/Invalid VITE_DEMO_MODE/);
  });

  it('rejects insecure or malformed API URLs in production', () => {
    const badUrls = [
      'http://api.example.com/v1',
      'http://localhost:8787/api/v1',
      '//evil.example.com/api',
      'javascript:alert(1)',
      'data:text/html,boom',
      'not-a-url',
    ];
    for (const url of badUrls) {
      const cfg = resolveAppConfig({
        MODE: 'production',
        VITE_APP_MODE: 'production',
        VITE_DATA_SOURCE: 'api',
        VITE_API_BASE_URL: url,
        VITE_DEMO_MODE: 'false',
      });
      expect(cfg.demoMode).toBe(false);
      expect(cfg.configError, `expected "${url}" to be rejected`).toBeTruthy();
    }
  });

  it('forbids demo or mock flags inside production or development modes', () => {
    const cases = [
      { MODE: 'production', VITE_APP_MODE: 'demo', VITE_DATA_SOURCE: 'mock', VITE_DEMO_MODE: 'true' },
      { MODE: 'production', VITE_APP_MODE: 'production', VITE_DATA_SOURCE: 'mock', VITE_DEMO_MODE: 'false' },
      { MODE: 'production', VITE_APP_MODE: 'production', VITE_DATA_SOURCE: 'api', VITE_DEMO_MODE: 'true', VITE_API_BASE_URL: '/api/v1' },
      { MODE: 'development', VITE_APP_MODE: 'development', VITE_DATA_SOURCE: 'mock', VITE_DEMO_MODE: 'false', VITE_API_BASE_URL: '/api/v1' },
      { MODE: 'development', VITE_APP_MODE: 'development', VITE_DATA_SOURCE: 'api', VITE_DEMO_MODE: 'true', VITE_API_BASE_URL: '/api/v1' },
      { MODE: 'demo', VITE_APP_MODE: 'demo', VITE_DATA_SOURCE: 'api', VITE_DEMO_MODE: 'true' },
      { MODE: 'demo', VITE_APP_MODE: 'demo', VITE_DATA_SOURCE: 'mock', VITE_DEMO_MODE: 'false' },
    ];
    for (const env of cases) {
      const cfg = resolveAppConfig(env);
      expect(cfg.demoMode).toBe(false);
      expect(cfg.configError).toBeTruthy();
    }
  });

  it('cannot be overridden via browser query parameters or browser storage', () => {
    window.history.replaceState({}, '', '/?demo=true&VITE_DEMO_MODE=true');
    localStorage.setItem('VITE_DEMO_MODE', 'true');
    sessionStorage.setItem('VITE_APP_MODE', 'demo');

    const cfg = resolveAppConfig({
      MODE: 'production',
      VITE_APP_MODE: 'production',
      VITE_DATA_SOURCE: 'api',
      VITE_API_BASE_URL: '/api/v1',
      VITE_DEMO_MODE: 'false',
    });
    expect(cfg.mode).toBe('production');
    expect(cfg.demoMode).toBe(false);
    expect(cfg.dataSource).toBe('api');

    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });
});
