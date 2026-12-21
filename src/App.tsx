import { useState } from 'react';
import { DashboardLayout, type DashboardRoute } from './components/layout/DashboardLayout';
import { OnboardingWizard } from './components/onboarding/OnboardingWizard';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AgentActivityPage } from './pages/AgentActivityPage';
import { AuthPage } from './pages/AuthPage';
import { LandingPage } from './pages/LandingPage';
import { MaintenanceTasksPage } from './pages/MaintenanceTasksPage';
import { MorningReportsPage } from './pages/MorningReportsPage';
import { OverviewPage } from './pages/OverviewPage';
import { PullRequestsPage } from './pages/PullRequestsPage';
import { RepositoriesPage } from './pages/RepositoriesPage';
import { SecurityCentrePage } from './pages/SecurityCentrePage';
import { SettingsPage } from './pages/SettingsPage';
import { UserManagementPage } from './pages/UserManagementPage';

function NightWatchShell() {
  const { user, isAuthenticated, loading, refreshUser } = useAuth();
  const [publicView, setPublicView] = useState<'landing' | 'login' | 'register'>('landing');
  const [dashboardRoute, setDashboardRoute] = useState<DashboardRoute>('overview');

  if (loading) {
    return (
      <div className="min-h-screen bg-[#090B0E] flex items-center justify-center text-slate-100">
        <div className="flex items-center gap-3">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-emerald-400 border-t-transparent" />
          <span className="font-display text-sm font-semibold">Initializing NightWatch Console...</span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    if (publicView === 'landing') {
      return (
        <LandingPage
          onGetStarted={() => setPublicView('register')}
          onSignIn={() => setPublicView('login')}
        />
      );
    }
    return (
      <AuthPage
        initialMode={publicView === 'register' ? 'register' : 'login'}
        onBackToLanding={() => setPublicView('landing')}
      />
    );
  }

  const showOnboarding = Boolean(user && !user.onboardingCompleted && !user.onboardingSkipped);

  return (
    <>
      {showOnboarding ? <OnboardingWizard onFinish={() => void refreshUser()} /> : null}

      <DashboardLayout activeRoute={dashboardRoute} onNavigate={setDashboardRoute}>
        {dashboardRoute === 'overview' && <OverviewPage onNavigate={setDashboardRoute} />}
        {dashboardRoute === 'repositories' && <RepositoriesPage />}
        {dashboardRoute === 'security' && <SecurityCentrePage />}
        {dashboardRoute === 'tasks' && <MaintenanceTasksPage />}
        {dashboardRoute === 'agents' && <AgentActivityPage />}
        {dashboardRoute === 'pull-requests' && <PullRequestsPage />}
        {dashboardRoute === 'reports' && <MorningReportsPage />}
        {dashboardRoute === 'users' && <UserManagementPage />}
        {dashboardRoute === 'settings' && <SettingsPage />}
      </DashboardLayout>
    </>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <NightWatchShell />
    </AuthProvider>
  );
}
