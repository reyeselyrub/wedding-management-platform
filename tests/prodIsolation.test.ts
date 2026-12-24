import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { envelopeSessionKeyFor } from '@/utils/envelope';

describe('Production service isolation and failed API behavior', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('src/services/api/index.ts has zero imports from mock services, demo data, or wedding.config', () => {
    const apiSource = readFileSync(join(process.cwd(), 'src/services/api/index.ts'), 'utf8');
    const imports = apiSource.match(/^\s*import\b.*$/gm)?.join('\n') ?? '';
    expect(imports).not.toMatch(/mock|data\/demo|wedding\.config/);
    expect(apiSource).not.toMatch(/\bsignInDemo\b/);
  });

  it('src/components/demo/demoRuntime.prod.tsx has zero imports from demo controls, demo hub, or mock services', () => {
    const prodRuntimeSource = readFileSync(join(process.cwd(), 'src/components/demo/demoRuntime.prod.tsx'), 'utf8');
    const imports = prodRuntimeSource.match(/import\s*\([^)]*\)|^\s*import\b.*$/gm)?.join('\n') ?? '';
    expect(imports).not.toMatch(/DemoControls|DemoHubPage|DemoLoginForm|services\/demo|services\/mock|data\/demo/);
  });

  it('fails closed when API config is missing: auth fails securely and services throw NOT_CONFIGURED without mock fallback', async () => {
    const { services } = await import('@/services/api/index');
    expect(services.authService.signInDemo).toBeUndefined();
    expect(services.emailService.isDeliveryConfigured()).toBe(false);

    await expect(services.authService.getSession()).resolves.toBeNull();
    await expect(services.authService.signIn({ email: 'owner@example.com', password: 'correct-horse-battery-staple' })).rejects.toMatchObject({
      code: 'NOT_CONFIGURED',
    });
    await expect(services.weddingService.getWedding()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    await expect(services.invitationService.resolveToken('demo-sophia')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    await expect(services.guestService.listGuestRows()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
  });

  it('propagates controlled errors on failed production API requests and never falls back to mock data', async () => {
    vi.doMock('@/config/app.config', () => ({
      appConfig: {
        mode: 'production',
        dataSource: 'api',
        apiBaseUrl: '/api/v1',
        demoMode: false,
        configError: null,
        studio: { name: 'Eva Coding Studio' },
        envelopeSessionKey: 'ai:envelope-opened',
      },
    }));

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const { services } = await import('@/services/api/index');

    // Network outage → ServiceError('NETWORK'), never mock wedding data
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(services.weddingService.getWedding()).rejects.toMatchObject({ name: 'ServiceError', code: 'NETWORK' });

    // 500 server failure → ServiceError('NETWORK'), never mock invitation
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Internal error' }), { status: 500, headers: { 'Content-Type': 'application/json' } }),
    );
    await expect(services.invitationService.resolveToken('some-token')).rejects.toMatchObject({ code: 'NETWORK' });

    // 429 rate limited → ServiceError('RATE_LIMITED')
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'RATE_LIMITED', message: 'Slow down' }), { status: 429, headers: { 'Content-Type': 'application/json' } }),
    );
    await expect(services.invitationService.resolveToken('some-token')).rejects.toMatchObject({ code: 'RATE_LIMITED' });

    // /session returning a spoofed demo session MUST be rejected (returns null)
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session: { kind: 'demo', user: { id: 'u1', name: 'Fake', email: 'f@example.com', role: 'owner', status: 'active' }, permissions: ['guests.manage'], issuedAt: '', expiresAt: '' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await expect(services.authService.getSession()).resolves.toBeNull();

    // Production signIn calls real /auth/csrf -> /auth/login and propagates 401 without mock fallback
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ csrfToken: 'pre-login-csrf-token-value' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'UNAUTHENTICATED', message: 'Invalid email or password.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await expect(services.authService.signIn({ email: 'owner@example.com', password: 'wrong-password' })).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('ignores sessionStorage clock overrides outside demo mode', async () => {
    sessionStorage.setItem('ai:demo-clock', String(new Date('2099-01-01T00:00:00Z').getTime()));
    const { clock } = await import('@/utils/clock');
    clock.setOverride(new Date('2099-01-01T00:00:00Z').getTime());
    expect(clock.isOverridden()).toBe(false);
    expect(Math.abs(clock.now() - Date.now())).toBeLessThan(5_000);
  });

  it('never embeds raw invitation tokens into sessionStorage key names', () => {
    const secretToken = 'secret_invitation_token_128bit_value';
    const key = envelopeSessionKeyFor(secretToken);
    expect(key).not.toContain(secretToken);
    expect(key).toMatch(/^ai:envelope-opened:inv-/);
    expect(envelopeSessionKeyFor(null)).toBe('ai:envelope-opened:public');
  });
});
