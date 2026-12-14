import React, { useEffect, useState } from 'react';
import {
  Code2,
  Plus,
  FolderOpen,
  Users,
  GitBranch,
  LogOut,
  Moon,
  Sun,
  KeyRound,
  Trash2,
  Check,
  Laptop,
  Search,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../lib/api';
import type { PendingInvitation, ProjectSummary, SessionItem, User } from '../types';

interface DashboardViewProps {
  user: User;
  pendingInvitations: PendingInvitation[];
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onUserUpdated: (user: User) => void;
  onOpenProject: (projectId: string) => void;
  onLogout: () => void;
  onRefreshMe: () => Promise<void>;
}

const COLOR_SWATCHES = ['#0EA5E9', '#10B981', '#F59E0B', '#EC4899', '#8B5CF6', '#14B8A6'];

export const DashboardView: React.FC<DashboardViewProps> = ({
  user,
  pendingInvitations,
  theme,
  onToggleTheme,
  onUserUpdated,
  onOpenProject,
  onLogout,
  onRefreshMe,
}) => {
  const [tab, setTab] = useState<'projects' | 'account'>('projects');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Create project form
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newVisibility, setNewVisibility] = useState<'private' | 'team'>('private');
  const [newTemplate, setNewTemplate] = useState('node_ts');
  const [creating, setCreating] = useState(false);

  // Invite token join
  const [inviteTokenInput, setInviteTokenInput] = useState('');
  const [inviteMessage, setInviteMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Account & sessions
  const [displayName, setDisplayName] = useState(user.displayName);
  const [bio, setBio] = useState(user.bio);
  const [avatarColor, setAvatarColor] = useState(user.avatarColor);
  const [profileStatus, setProfileStatus] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionItem[]>([]);

  const loadProjects = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ projects: ProjectSummary[] }>('/api/projects');
      setProjects(res.projects);
    } catch {
      // handled cleanly by empty state
    } finally {
      setLoading(false);
    }
  };

  const loadSessions = async () => {
    try {
      const res = await apiRequest<{ sessions: SessionItem[] }>('/api/auth/sessions');
      setSessions(res.sessions);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadProjects();
  }, []);

  useEffect(() => {
    if (tab === 'account') {
      loadSessions();
    }
  }, [tab]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const res = await apiRequest<{ project: { id: string } }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          description: newDesc.trim(),
          visibility: newVisibility,
          template: newTemplate,
        }),
      });
      setShowCreateModal(false);
      setNewName('');
      setNewDesc('');
      onOpenProject(res.project.id);
    } catch (err) {
      setInviteMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to create project' });
    } finally {
      setCreating(false);
    }
  };

  const handleAcceptInvite = async (token: string) => {
    setInviteMessage(null);
    try {
      const res = await apiRequest<{ projectId: string }>(`/api/projects/invitations/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
      });
      setInviteTokenInput('');
      await Promise.all([loadProjects(), onRefreshMe()]);
      onOpenProject(res.projectId);
    } catch (err) {
      setInviteMessage({ type: 'err', text: err instanceof Error ? err.message : 'Unable to accept invitation.' });
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileStatus(null);
    try {
      const res = await apiRequest<{ user: User }>('/api/auth/me', {
        method: 'PATCH',
        body: JSON.stringify({ displayName, bio, avatarColor }),
      });
      onUserUpdated(res.user);
      setProfileStatus('Profile saved.');
    } catch (err) {
      setProfileStatus(err instanceof Error ? err.message : 'Failed to update profile.');
    }
  };

  const handleRevokeSession = async (idPrefix: string) => {
    await apiRequest(`/api/auth/sessions/${encodeURIComponent(idPrefix)}`, { method: 'DELETE' });
    loadSessions();
  };

  const filteredProjects = projects.filter(
    (p) =>
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.description.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      <header className="flex items-center justify-between gap-8 px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F141F]">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <div className="w-7 h-7 rounded-md bg-sky-600 text-white flex items-center justify-center">
            <Code2 className="w-4 h-4" />
          </div>
          <span className="font-display text-base font-bold tracking-tight">Ryu</span>
        </div>

        <nav className="flex items-center gap-6 text-sm font-medium">
          <button
            type="button"
            onClick={() => setTab('projects')}
            className={`whitespace-nowrap shrink-0 py-1 transition-colors border-b-2 ${
              tab === 'projects'
                ? 'border-sky-500 text-slate-900 dark:text-white'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Projects
          </button>
          <button
            type="button"
            onClick={() => setTab('account')}
            className={`whitespace-nowrap shrink-0 py-1 transition-colors border-b-2 ${
              tab === 'account'
                ? 'border-sky-500 text-slate-900 dark:text-white'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Account & Sessions
          </button>
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle theme"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Project</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-8 space-y-8">
        {tab === 'projects' ? (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-bold tracking-tight">Workspaces</h1>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Signed in as {user.displayName} · @{user.username}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter projects..."
                    className="pl-9 pr-3 py-2 text-sm rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500 w-56"
                  />
                </div>
              </div>
            </div>

            {pendingInvitations.length > 0 && (
              <div className="bg-white dark:bg-[#111827] border border-sky-500/40 rounded-xl p-4 space-y-3">
                <h2 className="text-sm font-semibold">Pending Project Invitations</h2>
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {pendingInvitations.map((inv) => (
                    <div key={inv.id} className="py-2.5 flex items-center justify-between gap-4">
                      <div className="text-sm">
                        <span className="font-medium">{inv.project_name}</span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {' '}
                          · Role: {inv.role} · Invited by {inv.invited_by_name}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAcceptInvite(inv.token)}
                        className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium whitespace-nowrap"
                      >
                        Join Project
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {inviteMessage && (
              <div
                className={`p-3 rounded-lg text-xs border ${
                  inviteMessage.type === 'err'
                    ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
                    : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {inviteMessage.text}
              </div>
            )}

            {loading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-36 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 animate-pulse"
                  />
                ))}
              </div>
            ) : filteredProjects.length === 0 ? (
              <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-4">
                <FolderOpen className="w-8 h-8 text-slate-400 mx-auto" />
                <div className="space-y-1">
                  <h2 className="text-base font-semibold">No projects yet</h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    Create your first collaborative workspace or paste an invitation token from a teammate.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreateModal(true)}
                  className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-medium inline-flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  <span>Create First Project</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredProjects.map((project) => (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => onOpenProject(project.id)}
                    className="text-left bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 hover:border-sky-500/60 rounded-xl p-5 space-y-4 transition-colors"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="font-display text-base font-semibold truncate">{project.name}</h2>
                        <span className="text-xs font-mono text-sky-600 dark:text-sky-400 capitalize shrink-0">
                          {project.my_role}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2 min-h-[2rem]">
                        {project.description || 'No description provided.'}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span className="flex items-center gap-3">
                        <span className="inline-flex items-center gap-1">
                          <Users className="w-3.5 h-3.5" />
                          {project.member_count}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <GitBranch className="w-3.5 h-3.5" />
                          {project.branch_count}
                        </span>
                        <span>{project.file_count} files</span>
                      </span>
                      <span>{formatRelativeTime(project.updated_at)}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}

            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Have a collaborator invitation token? Enter it to join their workspace directly.
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (inviteTokenInput.trim()) handleAcceptInvite(inviteTokenInput.trim());
                }}
                className="flex items-center gap-2"
              >
                <div className="relative">
                  <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={inviteTokenInput}
                    onChange={(e) => setInviteTokenInput(e.target.value)}
                    placeholder="Paste invite token..."
                    className="pl-8 pr-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500 font-mono w-56"
                  />
                </div>
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium whitespace-nowrap"
                >
                  Accept Invite
                </button>
              </form>
            </div>
          </>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <section className="lg:col-span-6 bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-lg font-semibold">Profile Settings</h2>
                <button
                  type="button"
                  onClick={onLogout}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium text-red-600 dark:text-red-400 flex items-center gap-1.5"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>

              <form onSubmit={handleSaveProfile} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Email · Username
                  </label>
                  <div className="text-sm font-mono text-slate-700 dark:text-slate-300">
                    {user.email} · @{user.username}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    Display Name
                  </label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    Bio / Role Note
                  </label>
                  <textarea
                    rows={3}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="Backend engineer working on distributed sync..."
                    className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    Collaborator Cursor Color
                  </label>
                  <div className="flex items-center gap-2">
                    {COLOR_SWATCHES.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setAvatarColor(c)}
                        style={{ backgroundColor: c }}
                        className="w-7 h-7 rounded-full flex items-center justify-center text-white"
                      >
                        {avatarColor === c && <Check className="w-3.5 h-3.5" />}
                      </button>
                    ))}
                  </div>
                </div>
                {profileStatus && <p className="text-xs text-sky-500">{profileStatus}</p>}
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
                >
                  Save Profile
                </button>
              </form>
            </section>

            <section className="lg:col-span-6 bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
              <h2 className="font-display text-lg font-semibold">Active Sessions & Devices</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Your projects synchronize across every signed-in browser and device. Revoke access for any device you no longer use.
              </p>
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {sessions.map((s) => (
                  <div key={s.idPrefix} className="py-3 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <Laptop className="w-4 h-4 text-slate-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">
                          {s.deviceLabel} {s.isCurrent ? '(Current session)' : ''}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          Last active {formatRelativeTime(s.lastSeenAt)} · Started {new Date(s.createdAt).toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                    {!s.isCurrent && (
                      <button
                        type="button"
                        onClick={() => handleRevokeSession(s.idPrefix)}
                        className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/40 text-slate-400 hover:text-red-500"
                        title="Revoke session"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </main>

      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl max-w-md w-full p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Create New Project</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                Close
              </button>
            </div>
            <form onSubmit={handleCreateProject} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Project Name
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="distributed-worker-api"
                  className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Brief overview of what the team is building..."
                  className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    Starter Files
                  </label>
                  <select
                    value={newTemplate}
                    onChange={(e) => setNewTemplate(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  >
                    <option value="node_ts">JavaScript / Node</option>
                    <option value="web_app">Web App (HTML/CSS/JS)</option>
                    <option value="python_data">Python Pipeline</option>
                    <option value="empty">Empty Project</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    Access Policy
                  </label>
                  <select
                    value={newVisibility}
                    onChange={(e) => setNewVisibility(e.target.value as 'private' | 'team')}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  >
                    <option value="private">Private (Invite Only)</option>
                    <option value="team">Team Workspace</option>
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
                >
                  {creating ? 'Creating...' : 'Create Project'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
