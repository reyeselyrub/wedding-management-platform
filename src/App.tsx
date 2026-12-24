import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { DemoControls, DemoHubPage, isDemoRuntime } from '@/demo/runtime';
import { PreviewBanner } from '@/components/demo/PreviewBanner';
import { LoadingState } from '@/components/ui/States';
import { appConfig } from '@/config/app.config';
import { MotionProvider } from '@/context/MotionContext';
import { ToastProvider } from '@/context/ToastContext';
import { WeddingProvider } from '@/context/WeddingContext';
import { GuestSitePage } from '@/pages/GuestSitePage';

// Route-level code splitting: guests never download dashboard code, and vice versa.
// GuestSitePage (envelope shell) stays in the entry chunk so `/` renders the LCP
// envelope immediately without an extra lazy round-trip; full GuestSite sections
// remain lazy-loaded inside GuestSitePage.
const RsvpPage = lazy(() => import('@/pages/RsvpPage'));
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage'));
const DashboardApp = lazy(() => import('@/dashboard/DashboardApp'));

const PageFallback = () => <LoadingState label="Opening…" />;

function ConfigurationErrorView() {
  return (
    <main id="main" role="alert" style={{ padding: '4rem 1.5rem', maxWidth: '34rem', margin: '0 auto', textAlign: 'center' }}>
      <h1>Service unavailable</h1>
      <p style={{ marginTop: '0.75rem' }}>
        This wedding website is not configured for this environment yet. Please check back later or contact the site administrator.
      </p>
    </main>
  );
}

function RoutedApp() {
  const { pathname } = useLocation();
  const isDashboardRoute = pathname.startsWith('/dashboard');
  const isInviteOrRsvpRoute = pathname === '/invite' || pathname.startsWith('/invite/') || pathname === '/rsvp';

  return (
    <WeddingProvider fallback={<PageFallback />} allowUnloaded={isDashboardRoute || isInviteOrRsvpRoute}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/" element={<GuestSitePage />} />
          <Route path="/invite" element={<GuestSitePage />} />
          <Route path="/invite/:token" element={<GuestSitePage />} />
          <Route path="/invite/:token/rsvp" element={<RsvpPage />} />
          <Route path="/rsvp" element={<RsvpPage />} />
          <Route path="/demo" element={isDemoRuntime && appConfig.demoMode ? <DemoHubPage /> : <NotFoundPage />} />
          <Route path="/dashboard/*" element={<DashboardApp />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
      <PreviewBanner />
      {isDemoRuntime && appConfig.demoMode && <DemoControls />}
    </WeddingProvider>
  );
}

export function App() {
  if (appConfig.configError) {
    return (
      <MotionProvider>
        <ConfigurationErrorView />
      </MotionProvider>
    );
  }

  return (
    <MotionProvider>
      <ToastProvider>
        <BrowserRouter>
          <RoutedApp />
        </BrowserRouter>
      </ToastProvider>
    </MotionProvider>
  );
}
