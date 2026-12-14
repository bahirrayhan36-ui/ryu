import React, { useEffect, useState } from 'react';
import { Users, Shield, HardDrive, Settings, Copy, Check, Trash2, ArrowRightLeft } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type {
  ProjectInvitation,
  ProjectMember,
  ProjectRole,
  StorageConnection,
  StorageProviderCatalog,
  User,
} from '../../types';

interface MembersSettingsPanelProps {
  projectId: string;
  projectName: string;
  projectDescription: string;
  projectVisibility: 'private' | 'team';
  user: User;
  myRole: ProjectRole;
  members: ProjectMember[];
  invitations: ProjectInvitation[];
  onRefreshProject: () => Promise<void>;
  onProjectDeleted: () => void;
}

export const MembersSettingsPanel: React.FC<MembersSettingsPanelProps> = ({
  projectId,
  projectName,
  projectDescription,
  projectVisibility,
  user,
  myRole,
  members,
  invitations,
  onRefreshProject,
  onProjectDeleted,
}) => {
  const [subTab, setSubTab] = useState<'members' | 'storage' | 'settings'>('members');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<ProjectRole>('editor');
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Storage
  const [catalog, setCatalog] = useState<StorageProviderCatalog[]>([]);
  const [connections, setConnections] = useState<StorageConnection[]>([]);
  const [customLabel, setCustomLabel] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [customFolder, setCustomFolder] = useState('/Ryu');
  const [customToken, setCustomToken] = useState('');

  // Project settings
  const [editName, setEditName] = useState(projectName);
  const [editDesc, setEditDesc] = useState(projectDescription);
  const [editVis, setEditVis] = useState<'private' | 'team'>(projectVisibility);
  const [transferTarget, setTransferTarget] = useState('');

  const isOwner = myRole === 'owner';
  const isAdminOrOwner = myRole === 'owner' || myRole === 'admin';

  const loadStorage = async () => {
    const res = await apiRequest<{ catalog: StorageProviderCatalog[]; connections: StorageConnection[] }>(
      `/api/projects/${projectId}/storage`
    );
    setCatalog(res.catalog);
    setConnections(res.connections);
  };

  useEffect(() => {
    if (subTab === 'storage') {
      loadStorage();
    }
  }, [subTab, projectId]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest(`/api/projects/${projectId}/invitations`, {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      });
      setInviteEmail('');
      await onRefreshProject();
      setFeedback({ type: 'ok', text: 'Invitation created. Share the invite token or have them check their Ryu dashboard.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Invitation failed.' });
    }
  };

  const handleRoleChange = async (userId: string, role: ProjectRole) => {
    setFeedback(null);
    try {
      await apiRequest(`/api/projects/${projectId}/members/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      await onRefreshProject();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Role change failed.' });
    }
  };

  const handleRemoveMember = async (userId: string) => {
    setFeedback(null);
    try {
      await apiRequest(`/api/projects/${projectId}/members/${userId}`, { method: 'DELETE' });
      await onRefreshProject();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to remove member.' });
    }
  };

  const handleTransferOwnership = async () => {
    if (!transferTarget) return;
    setFeedback(null);
    try {
      await apiRequest(`/api/projects/${projectId}/transfer-ownership`, {
        method: 'POST',
        body: JSON.stringify({ targetUserId: transferTarget }),
      });
      await onRefreshProject();
      setFeedback({ type: 'ok', text: 'Project ownership transferred.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Transfer failed.' });
    }
  };

  const handleConnectOAuth = async (provider: StorageProviderCatalog['provider']) => {
    setFeedback(null);
    try {
      const res = await apiRequest<{ authorizeUrl?: string }>(`/api/projects/${projectId}/storage`, {
        method: 'POST',
        body: JSON.stringify({ provider }),
      });
      if (res.authorizeUrl) {
        setFeedback({ type: 'ok', text: `OAuth authorization URL ready: ${res.authorizeUrl}` });
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Provider setup error.' });
    }
  };

  const handleConnectCustomServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest(`/api/projects/${projectId}/storage`, {
        method: 'POST',
        body: JSON.stringify({
          provider: 'custom_server',
          displayLabel: customLabel.trim(),
          endpointUrl: customUrl.trim(),
          remoteFolder: customFolder.trim(),
          authToken: customToken.trim(),
        }),
      });
      setCustomLabel('');
      setCustomUrl('');
      setCustomToken('');
      await loadStorage();
      setFeedback({ type: 'ok', text: 'Custom storage server verified and connected.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to connect storage server.' });
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest(`/api/projects/${projectId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: editName.trim(), description: editDesc.trim(), visibility: editVis }),
      });
      await onRefreshProject();
      setFeedback({ type: 'ok', text: 'Project settings updated.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Update failed.' });
    }
  };

  const handleDeleteProject = async () => {
    await apiRequest(`/api/projects/${projectId}`, { method: 'DELETE' });
    onProjectDeleted();
  };

  return (
    <div className="h-full flex flex-col bg-white dark:bg-[#0F141F]">
      <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-6">
        <button
          type="button"
          onClick={() => setSubTab('members')}
          className={`text-xs font-semibold pb-1 border-b-2 inline-flex items-center gap-1.5 ${
            subTab === 'members'
              ? 'border-sky-500 text-slate-900 dark:text-white'
              : 'border-transparent text-slate-500'
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          <span>Collaborators & Permissions</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('storage')}
          className={`text-xs font-semibold pb-1 border-b-2 inline-flex items-center gap-1.5 ${
            subTab === 'storage'
              ? 'border-sky-500 text-slate-900 dark:text-white'
              : 'border-transparent text-slate-500'
          }`}
        >
          <HardDrive className="w-3.5 h-3.5" />
          <span>Cloud Storage (BYOS)</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('settings')}
          className={`text-xs font-semibold pb-1 border-b-2 inline-flex items-center gap-1.5 ${
            subTab === 'settings'
              ? 'border-sky-500 text-slate-900 dark:text-white'
              : 'border-transparent text-slate-500'
          }`}
        >
          <Settings className="w-3.5 h-3.5" />
          <span>Project Settings</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-4xl">
        {feedback && (
          <div
            className={`p-3 rounded-lg text-xs border ${
              feedback.type === 'err'
                ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
                : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {subTab === 'members' && (
          <>
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-600 dark:text-slate-300 space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-sky-500" />
                <span>Creator-Independent Availability & Server-Enforced RBAC</span>
              </div>
              <p>
                Project permissions and files live persistently on Ryu&apos;s server. Authorized collaborators continue editing and synchronizing even when the original creator is signed out or offline.
              </p>
            </div>

            {isAdminOrOwner && (
              <form
                onSubmit={handleInvite}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3"
              >
                <h3 className="text-xs font-semibold">Invite Collaborator</h3>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="teammate@example.com"
                    className="flex-1 min-w-[200px] px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  />
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as ProjectRole)}
                    className="px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  >
                    <option value="editor">Editor</option>
                    <option value="reviewer">Reviewer</option>
                    <option value="viewer">Viewer</option>
                    {isOwner && <option value="admin">Administrator</option>}
                  </select>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium whitespace-nowrap"
                  >
                    Send Invite
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-500">Project Members ({members.length})</h3>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                {members.map((m) => (
                  <div key={m.id} className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-7 h-7 rounded-full text-white font-semibold flex items-center justify-center shrink-0"
                        style={{ backgroundColor: m.avatar_color }}
                      >
                        {m.display_name.slice(0, 1).toUpperCase()}
                      </span>
                      <div className="min-w-0">
                        <div className="font-medium truncate">
                          {m.display_name} {m.user_id === user.id ? '(You)' : ''}
                        </div>
                        <div className="text-slate-500 truncate">
                          @{m.username} · {m.email}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {m.role === 'owner' ? (
                        <span className="font-mono text-sky-600 dark:text-sky-400 font-semibold">owner</span>
                      ) : isAdminOrOwner && (m.role !== 'admin' || isOwner) ? (
                        <select
                          value={m.role}
                          onChange={(e) => handleRoleChange(m.user_id, e.target.value as ProjectRole)}
                          className="px-2 py-1 rounded bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                        >
                          {isOwner && <option value="admin">admin</option>}
                          <option value="editor">editor</option>
                          <option value="reviewer">reviewer</option>
                          <option value="viewer">viewer</option>
                        </select>
                      ) : (
                        <span className="font-mono text-slate-500">{m.role}</span>
                      )}

                      {m.role !== 'owner' && (isAdminOrOwner || m.user_id === user.id) && (
                        <button
                          type="button"
                          onClick={() => handleRemoveMember(m.user_id)}
                          className="p-1 text-slate-400 hover:text-rose-500"
                          title={m.user_id === user.id ? 'Leave project' : 'Remove collaborator'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {invitations.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-500">Pending Invitations</h3>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                  {invitations.map((inv) => (
                    <div key={inv.id} className="px-4 py-2.5 flex items-center justify-between gap-4 text-xs">
                      <div>
                        <span className="font-medium">{inv.email}</span>
                        <span className="text-slate-500"> · {inv.role} · Token: </span>
                        <code className="font-mono text-sky-500">{inv.token}</code>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(inv.token);
                          setCopiedToken(inv.id);
                          setTimeout(() => setCopiedToken(null), 1500);
                        }}
                        className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                      >
                        {copiedToken === inv.id ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedToken === inv.id ? 'Copied' : 'Copy Token'}</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {subTab === 'storage' && (
          <div className="space-y-6">
            <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
              <p>
                Connect an external cloud storage provider for project archive backups. Ryu coordinates real-time editing, permissions, and version history independently; cloud storage providers act as downstream archive adapters.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {catalog.map((item) => (
                <div
                  key={item.provider}
                  className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold">{item.name}</h3>
                    <span className="text-xs font-mono text-slate-500">
                      {item.configured ? 'Ready' : 'Env Required'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{item.description}</p>
                  {item.missingEnvVars.length > 0 && (
                    <div className="text-xs font-mono text-amber-600 dark:text-amber-400">
                      Missing server config: {item.missingEnvVars.join(', ')}
                    </div>
                  )}
                  {item.provider !== 'custom_server' && isOwner && (
                    <button
                      type="button"
                      onClick={() => handleConnectOAuth(item.provider)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium"
                    >
                      {item.configured ? 'Connect via OAuth 2.0' : 'Check OAuth Configuration'}
                    </button>
                  )}
                </div>
              ))}
            </div>

            {isOwner && (
              <form
                onSubmit={handleConnectCustomServer}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3"
              >
                <h3 className="text-xs font-semibold">Connect User-Owned Server (WebDAV / HTTP)</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={customLabel}
                    onChange={(e) => setCustomLabel(e.target.value)}
                    placeholder="Label (e.g. Studio Nextcloud)"
                    className="px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  />
                  <input
                    type="url"
                    required
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                    placeholder="https://storage.yourdomain.com/webdav"
                    className="px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono"
                  />
                  <input
                    type="text"
                    value={customFolder}
                    onChange={(e) => setCustomFolder(e.target.value)}
                    placeholder="/Ryu/Backups"
                    className="px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono"
                  />
                  <input
                    type="password"
                    value={customToken}
                    onChange={(e) => setCustomToken(e.target.value)}
                    placeholder="Bearer token (optional, encrypted at rest)"
                    className="px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  />
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
                >
                  Verify & Connect Server
                </button>
              </form>
            )}

            {connections.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-500">Connected Storage Targets</h3>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                  {connections.map((c) => (
                    <div key={c.id} className="px-4 py-3 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-medium">{c.display_label}</div>
                        <div className="font-mono text-slate-500">
                          {c.endpoint_url} · {c.remote_folder} · {c.config_status}
                        </div>
                      </div>
                      {isOwner && (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiRequest(`/api/projects/${projectId}/storage/${c.id}`, {
                              method: 'DELETE',
                            });
                            loadStorage();
                          }}
                          className="text-slate-400 hover:text-rose-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {subTab === 'settings' && (
          <div className="space-y-6">
            {isAdminOrOwner ? (
              <form onSubmit={handleSaveSettings} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium mb-1">Project Name</label>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Description</label>
                  <textarea
                    rows={3}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Visibility</label>
                  <select
                    value={editVis}
                    onChange={(e) => setEditVis(e.target.value as 'private' | 'team')}
                    className="px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  >
                    <option value="private">Private</option>
                    <option value="team">Team</option>
                  </select>
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
                >
                  Save Project Settings
                </button>
              </form>
            ) : (
              <p className="text-xs text-slate-500">
                Only administrators or the project owner can modify project settings.
              </p>
            )}

            {isOwner && (
              <div className="pt-6 border-t border-slate-200 dark:border-slate-800 space-y-5">
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold flex items-center gap-1.5">
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    <span>Transfer Project Ownership</span>
                  </h3>
                  <div className="flex gap-2">
                    <select
                      value={transferTarget}
                      onChange={(e) => setTransferTarget(e.target.value)}
                      className="flex-1 px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                    >
                      <option value="">Select collaborator...</option>
                      {members
                        .filter((m) => m.user_id !== user.id)
                        .map((m) => (
                          <option key={m.user_id} value={m.user_id}>
                            {m.display_name} (@{m.username})
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={!transferTarget}
                      onClick={handleTransferOwnership}
                      className="px-3.5 py-2 rounded-lg border border-amber-500/40 text-amber-600 dark:text-amber-400 text-xs font-medium disabled:opacity-40"
                    >
                      Transfer
                    </button>
                  </div>
                </div>

                <div className="p-4 rounded-xl border border-red-500/30 bg-red-50/40 dark:bg-red-950/20 flex items-center justify-between gap-4">
                  <div className="text-xs">
                    <div className="font-semibold text-red-600 dark:text-red-400">Delete Project</div>
                    <div className="text-slate-500">
                      Permanently remove this workspace, all branches, and history.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDeleteProject}
                    className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium shrink-0"
                  >
                    Delete Project
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
