import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { LoadingState } from '@/components/ui/States';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { useOptionalWedding } from '@/context/WeddingContext';
import { DashboardLayout } from './DashboardLayout';
import { RequirePermission } from './components/Can';
import styles from './dashboard.module.css';

// Each dashboard screen is its own chunk.
const LoginPage = lazy(() => import('./pages/LoginPage'));
const ActivateAccountPage = lazy(() => import('./pages/ActivateAccountPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'));
const OverviewPage = lazy(() => import('./pages/OverviewPage'));
const GuestsPage = lazy(() => import('./pages/GuestsPage'));
const ImportPage = lazy(() => import('./pages/ImportPage'));
const InvitationsPage = lazy(() => import('./pages/InvitationsPage'));
const RsvpTrackingPage = lazy(() => import('./pages/RsvpTrackingPage'));
const PlusOnesPage = lazy(() => import('./pages/PlusOnesPage'));
const MealsPage = lazy(() => import('./pages/MealsPage'));
const SeatingPage = lazy(() => import('./pages/SeatingPage'));
const CommunicationsPage = lazy(() => import('./pages/CommunicationsPage'));
const SongsPage = lazy(() => import('./pages/SongsPage'));
const MessagesPage = lazy(() => import('./pages/MessagesPage'));
const WebsiteEditorPage = lazy(() => import('./pages/WebsiteEditorPage'));
const ExportsPage = lazy(() => import('./pages/ExportsPage'));
const TeamPage = lazy(() => import('./pages/TeamPage'));

/**
 * Couple / admin dashboard. Entirely separate from the guest experience:
 * its own layout, chunks and (demo or server AAL2) session.
 */
export default function DashboardApp() {
  return (
    <AuthProvider>
      <div className={styles.app}>
        <Suspense fallback={<LoadingState label="Loading dashboard…" />}>
          <Routes>
            <Route path="login" element={<LoginPage />} />
            <Route path="activate" element={<ActivateAccountPage />} />
            <Route path="forgot-password" element={<ForgotPasswordPage />} />
            <Route path="reset-password" element={<ResetPasswordPage />} />
            <Route element={<RequireSession />}>
              <Route index element={<RequireWeddingData title="Dashboard overview"><OverviewPage /></RequireWeddingData>} />
              <Route path="guests" element={<RequireWeddingData title="Guest list"><GuestsPage /></RequireWeddingData>} />
              <Route
                path="guests/import"
                element={
                  <RequirePermission permission="guests.manage">
                    <RequireWeddingData title="Import guests"><ImportPage /></RequireWeddingData>
                  </RequirePermission>
                }
              />
              <Route path="invitations" element={<RequireWeddingData title="Invitations"><InvitationsPage /></RequireWeddingData>} />
              <Route path="rsvps" element={<RequireWeddingData title="RSVP tracking"><RsvpTrackingPage /></RequireWeddingData>} />
              <Route path="plus-ones" element={<RequireWeddingData title="Plus-ones"><PlusOnesPage /></RequireWeddingData>} />
              <Route path="meals" element={<RequireWeddingData title="Meals & menu"><MealsPage /></RequireWeddingData>} />
              <Route path="seating" element={<RequireWeddingData title="Seating"><SeatingPage /></RequireWeddingData>} />
              <Route path="communications" element={<RequireWeddingData title="Communications"><CommunicationsPage /></RequireWeddingData>} />
              <Route path="songs" element={<RequireWeddingData title="Song requests"><SongsPage /></RequireWeddingData>} />
              <Route
                path="messages"
                element={
                  <RequirePermission permission="guests.manage">
                    <RequireWeddingData title="Guest messages"><MessagesPage /></RequireWeddingData>
                  </RequirePermission>
                }
              />
              <Route
                path="website"
                element={
                  <RequirePermission permission="website.edit">
                    <RequireWeddingData title="Website editor"><WebsiteEditorPage /></RequireWeddingData>
                  </RequirePermission>
                }
              />
              <Route
                path="exports"
                element={
                  <RequirePermission permission="data.export">
                    <RequireWeddingData title="Exports"><ExportsPage /></RequireWeddingData>
                  </RequirePermission>
                }
              />
              <Route path="team" element={<TeamPage />} />
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Route>
          </Routes>
        </Suspense>
      </div>
    </AuthProvider>
  );
}

/** Route guard. UI only — the server and PostgreSQL RLS enforce AAL2 & permissions on every request. */
function RequireSession() {
  const { session, loading } = useAuth();
  if (loading) return <LoadingState label="Checking your session…" />;
  if (!session) return <Navigate to="/dashboard/login" replace />;
  return <DashboardLayout />;
}

/**
 * Guards Phase 4A live screens (`/dashboard/guests`, `/dashboard/website`) until
 * authenticated wedding metadata has hydrated from the backend. Never falls back
 * to mock business data.
 */
function RequireWeddingData({ title, children }: { title: string; children: ReactNode }) {
  const wedding = useOptionalWedding();
  if (wedding) return <>{children}</>;

  return <LoadingState label={`Loading ${title.toLowerCase()}…`} />;
}
