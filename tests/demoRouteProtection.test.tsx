import { Suspense } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DemoControls, DemoHubPage, DemoLogin, isDemoRuntime } from '@/demo/runtime';
import { AuthProvider } from '@/context/AuthContext';
import { MotionProvider } from '@/context/MotionContext';
import { ToastProvider } from '@/context/ToastContext';
import { WeddingProvider } from '@/context/WeddingContext';
import { weddingConfig } from '@/config/wedding.config';
import LoginPage from '@/dashboard/pages/LoginPage';
import RsvpPage from '@/pages/RsvpPage';
import { Welcome } from '@/sections/site/Welcome';
import { weddingService } from '@/services';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  Object.defineProperty(window, 'IntersectionObserver', {
    writable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Demo route, control, and auth restrictions in production runtime', () => {
  it('production demoRuntime exports disabled stubs only', () => {
    expect(isDemoRuntime).toBe(false);
    expect(DemoLogin).toBeNull();
    const { container } = render(<DemoControls />);
    expect(container.innerHTML).toBe('');
  });

  it('direct navigation to /demo renders 404 NotFoundPage in production runtime', async () => {
    vi.spyOn(weddingService, 'getWedding').mockResolvedValue(structuredClone(weddingConfig));
    render(
      <WeddingProvider fallback={<div>Loading</div>}>
        <MemoryRouter initialEntries={['/demo']}>
          <Suspense fallback={<div>Loading</div>}>
            <Routes>
              <Route path="/demo" element={<DemoHubPage />} />
            </Routes>
          </Suspense>
        </MemoryRouter>
      </WeddingProvider>,
    );
    expect(await screen.findByText(/This page has wandered off/i)).toBeTruthy();
    expect(screen.queryByText(/Portfolio demo/i)).toBeNull();
    expect(screen.queryByText(/Open the invitation as a guest/i)).toBeNull();
  });

  it('LoginPage exposes no demo role picker and fails securely on sign-in in production runtime', async () => {
    vi.spyOn(weddingService, 'getWedding').mockResolvedValue(structuredClone(weddingConfig));

    render(
      <MotionProvider>
        <ToastProvider>
          <WeddingProvider fallback={<div>Loading</div>}>
            <AuthProvider>
              <MemoryRouter initialEntries={['/dashboard/login']}>
                <Routes>
                  <Route path="/dashboard/login" element={<LoginPage />} />
                </Routes>
              </MemoryRouter>
            </AuthProvider>
          </WeddingProvider>
        </ToastProvider>
      </MotionProvider>,
    );

    const submit = await screen.findByRole('button', { name: /^Sign in$/i });
    expect(screen.queryByText(/Enter demo dashboard/i)).toBeNull();
    expect(screen.queryByText(/Explore the dashboard as/i)).toBeNull();

    fireEvent.change(screen.getByLabelText(/Email/i), { target: { value: 'owner@example.com' } });
    fireEvent.change(screen.getByLabelText(/Password/i), { target: { value: 'super-secret-password' } });
    fireEvent.click(submit);

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toMatch(/VITE_APP_MODE is not configured|backend API is not configured/i);
    });
  });

  it('public /rsvp and Welcome do not render /demo shortcuts in production runtime', async () => {
    vi.spyOn(weddingService, 'getWedding').mockResolvedValue(structuredClone(weddingConfig));

    render(
      <MotionProvider>
        <ToastProvider>
          <WeddingProvider fallback={<div>Loading</div>}>
            <MemoryRouter initialEntries={['/rsvp']}>
              <Routes>
                <Route path="/rsvp" element={<RsvpPage />} />
              </Routes>
            </MemoryRouter>
          </WeddingProvider>
        </ToastProvider>
      </MotionProvider>,
    );

    expect(await screen.findByText(/RSVP with your personal link/i)).toBeTruthy();
    expect(screen.queryByText(/Exploring the demo/i)).toBeNull();

    cleanup();
    vi.spyOn(weddingService, 'getWedding').mockResolvedValue(structuredClone(weddingConfig));

    render(
      <MotionProvider>
        <WeddingProvider fallback={<div>Loading</div>}>
          <MemoryRouter>
            <Welcome invitation={null} loading={false} rsvpHref="/rsvp" />
          </MemoryRouter>
        </WeddingProvider>
      </MotionProvider>,
    );

    expect(await screen.findByText(/Received an invitation/i)).toBeTruthy();
    expect(screen.queryByText(/Exploring the demo/i)).toBeNull();
  });
});
