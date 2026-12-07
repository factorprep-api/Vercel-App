import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import { useAuth } from './hooks/useAuth';
import AppShell from './components/AppShell';
import ErrorBoundary from './components/ErrorBoundary';

// Lazy load pages for code splitting
const Login = lazy(() => import('./pages/Login'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const AthleteHub = lazy(() => import('./pages/AthleteHub'));
const CoachHub = lazy(() => import('./pages/CoachHub'));
const MyProgress = lazy(() => import('./pages/MyProgress'));
const ProgramViewer = lazy(() => import('./pages/ProgramViewer'));
const ExerciseLibrary = lazy(() => import('./pages/ExerciseLibrary'));
const ProgramBuilder = lazy(() => import('./pages/ProgramBuilder'));
const ProgramLibrary = lazy(() => import('./pages/ProgramLibrary'));
const Shop = lazy(() => import('./pages/Shop'));
const Whiteboard = lazy(() => import('./pages/Whiteboard'));
const CoachResults = lazy(() => import('./pages/CoachResults'));
const AuditView = lazy(() => import('./pages/AuditView'));
const IntervalTimer = lazy(() => import('./pages/IntervalTimer')); 
const ManageShop = lazy(() => import('./pages/ManageShop')); 

// THE NEW PODS
const AthleteWellness = lazy(() => import('./pages/AthleteWellness'));
const AthleteMedical = lazy(() => import('./pages/AthleteMedical'));
const AthleteSchedule = lazy(() => import('./pages/AthleteSchedule'));
const AthleteNutrition = lazy(() => import('./pages/AthleteNutrition'));
const CoachSchedule = lazy(() => import('./pages/CoachSchedule'));


const LoadingFallback = () => (
  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', fontFamily: '"Roboto Flex", sans-serif' }}>
    <p>Loading...</p>
  </div>
);

function ProtectedRoute({ allowedRoles, children }) {
  const { isAuthenticated, isLoading, role } = useAuth();
  
  if (isLoading) return <LoadingFallback />;
  
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!allowedRoles.includes(role)) return <Navigate to="/" replace />;
  
  // ErrorBoundary: a crash inside a lazy page must never blank the whole
  // app — it degrades to a friendly error card on that page only.
  return <AppShell><ErrorBoundary>{children}</ErrorBoundary></AppShell>;
}

export default function App() {
  const { isAuthenticated, isLoading, role } = useAuth();

  // The Lock: Forces app to wait until role is verified
  if (isLoading || (isAuthenticated && !role)) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', fontFamily: '"Roboto Flex", sans-serif' }}>
        <p>Verifying permissions...</p>
      </div>
    );
  }

  return (
    <Router>
      <Routes>
        <Route path="/login" element={
          !isAuthenticated ? (
            <Suspense fallback={<LoadingFallback />}>
              <Login />
            </Suspense>
          ) : (
            <Navigate to="/" replace />
          )
        } />
        
        <Route path="/reset-password" element={
          // Public (no ProtectedRoute): the Supabase recovery token in the URL
          // establishes the session — the page itself validates the link.
          <Suspense fallback={<LoadingFallback />}>
            <ResetPassword />
          </Suspense>
        } />

        <Route path="/" element={
          isAuthenticated ? (
            <AppShell>
              <ErrorBoundary>
                <Suspense fallback={<LoadingFallback />}>
                  {role === 'coach' ? <CoachHub /> : <AthleteHub />}
                </Suspense>
              </ErrorBoundary>
            </AppShell>
          ) : (
            <Navigate to="/login" replace />
          )
        } />
        
        <Route path="/athlete-hub" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><AthleteHub /></Suspense>
          </ProtectedRoute>
        } />

        <Route path="/progress" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><MyProgress /></Suspense>
          </ProtectedRoute>
        } />
        
        <Route path="/program-viewer" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><ProgramViewer /></Suspense>
          </ProtectedRoute>
        } />
        
        <Route path="/shop" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><Shop /></Suspense>
          </ProtectedRoute>
        } />

        <Route path="/manage-shop" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><ManageShop /></Suspense>
          </ProtectedRoute>
        } />
        
        <Route path="/exercise-library" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><ExerciseLibrary /></Suspense>
          </ProtectedRoute>
        } />
        
        <Route path="/program-builder" element={
          <ProtectedRoute allowedRoles={['coach']}>
            <Suspense fallback={<LoadingFallback />}><ProgramBuilder /></Suspense>
          </ProtectedRoute>
        } />
        
        <Route path="/program-library" element={
          <ProtectedRoute allowedRoles={['coach']}>
            <Suspense fallback={<LoadingFallback />}><ProgramLibrary /></Suspense>
          </ProtectedRoute>
        } />
        
        <Route path="/whiteboard" element={
          <ProtectedRoute allowedRoles={['coach']}>
            <Suspense fallback={<LoadingFallback />}><Whiteboard /></Suspense>
          </ProtectedRoute>
        } />

        <Route path="/coach-results" element={
          <ProtectedRoute allowedRoles={['coach']}>
            <Suspense fallback={<LoadingFallback />}><CoachResults /></Suspense>
          </ProtectedRoute>
        } />

         <Route path="/audit" element={
          <ProtectedRoute allowedRoles={['coach']}>
            <Suspense fallback={<LoadingFallback />}><AuditView /></Suspense>
          </ProtectedRoute>
        } />

                <Route path="/coach-schedule" element={
          <ProtectedRoute allowedRoles={['coach']}>
            <Suspense fallback={<LoadingFallback />}><CoachSchedule /></Suspense>
          </ProtectedRoute>
        } />

        <Route path="/interval-timer" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><IntervalTimer /></Suspense>
          </ProtectedRoute>
        } />

        {/* --- NEW POD ROUTES --- */}
        <Route path="/athlete-wellness" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><AthleteWellness /></Suspense>
          </ProtectedRoute>
        } />

        <Route path="/athlete-medical" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><AthleteMedical /></Suspense>
          </ProtectedRoute>
        } />

        <Route path="/athlete-schedule" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><AthleteSchedule /></Suspense>
          </ProtectedRoute>
        } />

        <Route path="/athlete-nutrition" element={
          <ProtectedRoute allowedRoles={['athlete', 'coach']}>
            <Suspense fallback={<LoadingFallback />}><AthleteNutrition /></Suspense>
          </ProtectedRoute>
        } />
      </Routes>
    </Router>
  );
}
