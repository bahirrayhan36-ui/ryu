import { useCallback, useEffect, useState } from 'react';
import { apiRequest, setMemorySessionToken } from './lib/api';
import type { PendingInvitation, User } from './types';
import { AuthView } from './components/AuthView';
import { DashboardView } from './components/DashboardView';
import { WorkspaceView } from './components/WorkspaceView';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [pendingInvitations, setPendingInvitations] = useState<PendingInvitation[]>([]);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('ryu_theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('ryu_theme', theme);
  }, [theme]);

  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));

  const refreshMe = useCallback(async () => {
    try {
      const res = await apiRequest<{ user: User; pendingInvitations: PendingInvitation[] }>('/api/auth/me');
      setUser(res.user);
      setPendingInvitations(res.pendingInvitations ?? []);
    } catch {
      setUser(null);
      setPendingInvitations([]);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setMemorySessionToken(null);
    setUser(null);
    setActiveProjectId(null);
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F17] text-sm text-slate-500">
        Initializing Ryu workspace...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        theme={theme}
        onToggleTheme={toggleTheme}
        onAuthenticated={(u) => {
          setUser(u);
          refreshMe();
        }}
      />
    );
  }

  if (activeProjectId) {
    return (
      <WorkspaceView
        projectId={activeProjectId}
        user={user}
        theme={theme}
        onToggleTheme={toggleTheme}
        onBackToDashboard={() => setActiveProjectId(null)}
      />
    );
  }

  return (
    <DashboardView
      user={user}
      pendingInvitations={pendingInvitations}
      theme={theme}
      onToggleTheme={toggleTheme}
      onUserUpdated={setUser}
      onOpenProject={(id) => setActiveProjectId(id)}
      onLogout={handleLogout}
      onRefreshMe={refreshMe}
    />
  );
}
