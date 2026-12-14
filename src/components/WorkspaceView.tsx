import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckSquare,
  Code2,
  Download,
  FolderTree,
  GitBranch,
  History,
  Moon,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Save,
  Search,
  Settings,
  Sparkles,
  Sun,
  Wand2,
  X,
  AlertCircle,
  Camera,
} from 'lucide-react';
import { apiRequest, ApiError, getMemorySessionToken } from '../lib/api';
import type {
  Branch,
  ConflictPayload,
  DisconnectedPresence,
  FileItem,
  OnlinePresence,
  ProjectInvitation,
  ProjectMember,
  ProjectRole,
  User,
} from '../types';
import { CodeEditor, type CodeEditorHandle, type EditorDiagnostic } from './CodeEditor';
import { TerminalPanel } from './TerminalPanel';
import { ConflictModal } from './ConflictModal';
import { BranchModal } from './BranchModal';
import { ExplorerPanel } from './panels/ExplorerPanel';
import { SearchPanel } from './panels/SearchPanel';
import { VersionsPanel } from './panels/VersionsPanel';
import { ActivityReplayPanel } from './panels/ActivityReplayPanel';
import { NotebookPanel } from './panels/NotebookPanel';
import { CollabTasksReviewsPanel } from './panels/CollabTasksReviewsPanel';
import { MembersSettingsPanel } from './panels/MembersSettingsPanel';
import { AssistantPanel } from './panels/AssistantPanel';

interface WorkspaceViewProps {
  projectId: string;
  user: User;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onBackToDashboard: () => void;
}

interface ProjectMetaResponse {
  project: {
    id: string;
    name: string;
    description: string;
    owner_id: string;
    default_branch_id: string;
    visibility: 'private' | 'team';
  };
  myRole: ProjectRole;
  branches: Branch[];
  members: ProjectMember[];
  invitations: ProjectInvitation[];
  onlineMembers: OnlinePresence[];
  recentlyDisconnected?: DisconnectedPresence[];
}

export const WorkspaceView: React.FC<WorkspaceViewProps> = ({
  projectId,
  user,
  theme,
  onToggleTheme,
  onBackToDashboard,
}) => {
  const [meta, setMeta] = useState<ProjectMetaResponse | null>(null);
  const [branchId, setBranchId] = useState<string>('');
  const [files, setFiles] = useState<FileItem[]>([]);
  const [deletedFiles, setDeletedFiles] = useState<FileItem[]>([]);
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeFileId, setActiveFileId] = useState<string | null>(null);

  // Local editor drafts: fileId -> { content, baseVersion, baseContent, dirty }
  const [drafts, setDrafts] = useState<
    Record<string, { content: string; baseVersion: number; baseContent: string; dirty: boolean }>
  >({});
  const [savingFileId, setSavingFileId] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<string>('Synced');
  const [conflict, setConflict] = useState<ConflictPayload | null>(null);
  const [diagnostics, setDiagnostics] = useState<EditorDiagnostic[]>([]);
  const [cursorPos, setCursorPos] = useState<{ line: number; ch: number }>({ line: 1, ch: 1 });

  // Navigation & layout
  const [mainView, setMainView] = useState<'code' | 'history' | 'notebook' | 'collab' | 'settings'>('code');
  const [leftTab, setLeftTab] = useState<'explorer' | 'search' | 'versions'>('explorer');
  const [showLeftPanel, setShowLeftPanel] = useState(true);
  const [showBottomPanel, setShowBottomPanel] = useState(true);
  const [bottomTab, setBottomTab] = useState<'terminal' | 'problems'>('terminal');
  const [showRightPanel, setShowRightPanel] = useState(false);
  const [showBranchModal, setShowBranchModal] = useState(false);
  const [showSnapshotPrompt, setShowSnapshotPrompt] = useState(false);
  const [quickSnapName, setQuickSnapName] = useState('');
  const [showPresenceMenu, setShowPresenceMenu] = useState(false);

  // WebSocket real-time state
  const [wsStatus, setWsStatus] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting');
  const [onlineMembers, setOnlineMembers] = useState<OnlinePresence[]>([]);
  const [recentlyDisconnected, setRecentlyDisconnected] = useState<DisconnectedPresence[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const clientIdRef = useRef<string | null>(null);
  const editorControlsRef = useRef<CodeEditorHandle | null>(null);

  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  const canEdit =
    meta?.myRole === 'owner' || meta?.myRole === 'admin' || meta?.myRole === 'editor';

  const loadProjectMeta = useCallback(async () => {
    const res = await apiRequest<ProjectMetaResponse>(`/api/projects/${projectId}`);
    setMeta(res);
    setOnlineMembers(res.onlineMembers);
    setRecentlyDisconnected(res.recentlyDisconnected ?? []);
    setBranchId((prev) => prev || res.project.default_branch_id);
  }, [projectId]);

  const loadFiles = useCallback(
    async (targetBranchId: string) => {
      if (!targetBranchId) return;
      const res = await apiRequest<{ files: FileItem[] }>(
        `/api/projects/${projectId}/branches/${targetBranchId}/files?includeDeleted=1`
      );
      const active = res.files.filter((f) => !f.is_deleted);
      const deleted = res.files.filter((f) => f.is_deleted);
      setFiles(active);
      setDeletedFiles(deleted);

      setDrafts((prev) => {
        const next = { ...prev };
        for (const f of active) {
          if (f.is_folder) continue;
          const cur = next[f.id];
          if (!cur || !cur.dirty) {
            next[f.id] = {
              content: f.content,
              baseVersion: f.version,
              baseContent: f.content,
              dirty: false,
            };
          }
        }
        return next;
      });

      setOpenTabs((prev) => {
        const valid = prev.filter((id) => active.some((f) => f.id === id && !f.is_folder));
        if (valid.length > 0) return valid;
        const first = active.find((f) => !f.is_folder);
        return first ? [first.id] : [];
      });

      setActiveFileId((prev) => {
        if (prev && active.some((f) => f.id === prev && !f.is_folder)) return prev;
        const first = active.find((f) => !f.is_folder);
        return first ? first.id : null;
      });
    },
    [projectId]
  );

  useEffect(() => {
    loadProjectMeta().catch(() => onBackToDashboard());
  }, [loadProjectMeta, onBackToDashboard]);

  useEffect(() => {
    if (branchId) {
      loadFiles(branchId);
    }
  }, [branchId, loadFiles]);

  // WebSocket Connection & Reconnection Handling
  useEffect(() => {
    if (!branchId) return;
    let disposed = false;
    let reconnectAttempt = 0;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (disposed) return;
      setWsStatus(reconnectAttempt === 0 ? 'connecting' : 'reconnecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const token = getMemorySessionToken();
      const wsUrl = `${proto}//${window.location.host}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) return;
        const wasReconnect = reconnectAttempt > 0;
        reconnectAttempt = 0;
        setWsStatus('connected');
        ws.send(
          JSON.stringify({
            event: 'join_project',
            payload: { projectId, branchId, fileId: activeFileId },
          })
        );
        if (wasReconnect) {
          loadFiles(branchId);
          loadProjectMeta();
        }
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { event: string; payload: Record<string, unknown> };
          if (msg.event === 'ws:ready') {
            clientIdRef.current = String(msg.payload.clientId ?? '');
          } else if (msg.event === 'presence:update') {
            setOnlineMembers((msg.payload.members as OnlinePresence[]) ?? []);
            setRecentlyDisconnected((msg.payload.recentlyDisconnected as DisconnectedPresence[]) ?? []);
          } else if (msg.event === 'file:checkpoint') {
            const fId = String(msg.payload.fileId ?? '');
            const msgBranchId = String(msg.payload.branchId ?? '');
            const version = Number(msg.payload.version ?? 0);
            if (msgBranchId === branchId && fId) {
              setFiles((prev) => prev.map((f) => (f.id === fId ? { ...f, version } : f)));
              setDrafts((prev) =>
                prev[fId]
                  ? {
                      ...prev,
                      [fId]: {
                        ...prev[fId],
                        baseVersion: version,
                        baseContent: prev[fId].content,
                        dirty: false,
                      },
                    }
                  : prev
              );
              setSaveStatus(`Synced v${version}`);
            }
          } else if (msg.event === 'file:updated') {
            const updated = msg.payload.file as FileItem;
            const msgBranchId = String(msg.payload.branchId ?? '');
            if (msgBranchId !== branchId) return;

            setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
            setDrafts((prev) => ({
              ...prev,
              [updated.id]: {
                content: updated.content,
                baseVersion: updated.version,
                baseContent: updated.content,
                dirty: false,
              },
            }));
            setSaveStatus(`Synced v${updated.version}`);
          } else if (msg.event === 'tree:changed') {
            loadFiles(branchId);
          } else if (msg.event === 'branches:updated' || msg.event === 'members:updated' || msg.event === 'project:updated') {
            loadProjectMeta();
          } else if (msg.event === 'project:deleted') {
            onBackToDashboard();
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setWsStatus('reconnecting');
        const delay = Math.min(10000, 1000 * Math.pow(2, reconnectAttempt));
        reconnectAttempt += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [projectId, branchId, loadFiles, loadProjectMeta, onBackToDashboard]);

  const activeFile = useMemo(
    () => files.find((f) => f.id === activeFileId && !f.is_folder) ?? null,
    [files, activeFileId]
  );

  const activeDraft = activeFile ? drafts[activeFile.id] : undefined;
  const activeContent = activeDraft?.content ?? activeFile?.content ?? '';
  const isDirty = Boolean(activeDraft?.dirty);

  const remoteCollaborators = useMemo(
    () => onlineMembers.filter((m) => m.clientId !== clientIdRef.current),
    [onlineMembers]
  );

  const saveFile = useCallback(
    async (fileId: string, contentOverride?: string, forceResolution = false, commitMessage = '') => {
      if (!canEdit || !branchId) return;
      const draft = draftsRef.current[fileId];
      const file = files.find((f) => f.id === fileId);
      if (!file) return;

      const contentToSave = contentOverride ?? draft?.content ?? file.content;
      const baseVersion = draft?.baseVersion ?? file.version;
      const baseContent = draft?.baseContent ?? file.content;

      setSavingFileId(fileId);
      setSaveStatus('Saving...');
      try {
        const res = await apiRequest<{ file: FileItem; unchanged?: boolean }>(
          `/api/projects/${projectId}/branches/${branchId}/files/${fileId}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              content: contentToSave,
              baseVersion,
              baseContent,
              commitMessage,
              forceResolution,
            }),
          }
        );

        setFiles((prev) => prev.map((f) => (f.id === fileId ? res.file : f)));
        setDrafts((prev) => ({
          ...prev,
          [fileId]: {
            content: res.file.content,
            baseVersion: res.file.version,
            baseContent: res.file.content,
            dirty: false,
          },
        }));
        setSaveStatus(`Saved v${res.file.version}`);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.data && typeof err.data === 'object') {
          setConflict(err.data as ConflictPayload);
          setSaveStatus('Conflict — action required');
        } else {
          setSaveStatus(err instanceof Error ? err.message : 'Save failed');
        }
      } finally {
        setSavingFileId(null);
      }
    },
    [branchId, canEdit, files, projectId]
  );

  const handleEditorChange = useCallback(
    (nextValue: string) => {
      if (!activeFile) return;
      const fId = activeFile.id;
      setDrafts((prev) => ({
        ...prev,
        [fId]: {
          content: nextValue,
          baseVersion: prev[fId]?.baseVersion ?? activeFile.version,
          baseContent: prev[fId]?.baseContent ?? activeFile.content,
          dirty: nextValue !== (prev[fId]?.baseContent ?? activeFile.content),
        },
      }));
      if (canEdit && nextValue !== (draftsRef.current[fId]?.baseContent ?? activeFile.content)) {
        setSaveStatus('Live CRDT syncing');
      }
    },
    [activeFile, canEdit]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (activeFile && canEdit) {
          saveFile(activeFile.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeFile, canEdit, saveFile]);

  const openFile = (fileId: string) => {
    setOpenTabs((prev) => (prev.includes(fileId) ? prev : [...prev, fileId]));
    setActiveFileId(fileId);
    setMainView('code');
    const target = files.find((f) => f.id === fileId);
    if (wsRef.current?.readyState === WebSocket.OPEN && target) {
      wsRef.current.send(
        JSON.stringify({
          event: 'cursor_move',
          payload: { branchId, fileId: target.id, filePath: target.path, cursor: { line: 1, ch: 1 } },
        })
      );
    }
  };

  const closeTab = (fileId: string) => {
    setOpenTabs((prev) => {
      const next = prev.filter((id) => id !== fileId);
      if (activeFileId === fileId) {
        setActiveFileId(next[next.length - 1] ?? null);
      }
      return next;
    });
  };

  const handleCursorChange = (line: number, ch: number) => {
    setCursorPos({ line, ch });
    if (wsRef.current?.readyState === WebSocket.OPEN && activeFile) {
      wsRef.current.send(
        JSON.stringify({
          event: 'cursor_move',
          payload: { branchId, fileId: activeFile.id, filePath: activeFile.path, cursor: { line, ch } },
        })
      );
    }
  };

  const handleQuickSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickSnapName.trim()) return;
    await apiRequest(`/api/projects/${projectId}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ branchId, name: quickSnapName.trim(), description: 'Workspace checkpoint' }),
    });
    setQuickSnapName('');
    setShowSnapshotPrompt(false);
    setSaveStatus('Snapshot saved');
  };

  const handleExportZip = () => {
    const token = getMemorySessionToken();
    const url = `/api/projects/${projectId}/export?branchId=${encodeURIComponent(branchId)}`;
    fetch(url, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((res) => res.blob())
      .then((blob) => {
        const dlUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = dlUrl;
        a.download = `${meta?.project.name ?? 'project'}.zip`;
        a.click();
        URL.revokeObjectURL(dlUrl);
      });
  };

  const activeBranch = meta?.branches.find((b) => b.id === branchId);

  if (!meta) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F17] text-sm text-slate-500">
        Loading workspace...
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 overflow-hidden">
      <header className="h-12 px-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F141F] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToDashboard}
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
            title="Back to projects"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="font-display font-bold tracking-tight whitespace-nowrap">Ryu</span>
            <span className="text-slate-400">/</span>
            <span className="font-medium truncate">{meta.project.name}</span>
          </div>

          <button
            type="button"
            onClick={() => setShowBranchModal(true)}
            className="ml-2 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-mono inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <GitBranch className="w-3.5 h-3.5 text-sky-500" />
            <span>{activeBranch?.name ?? 'main'}</span>
          </button>
        </div>

        <nav className="hidden lg:flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg text-xs">
          {[
            { id: 'code', label: 'Code', icon: Code2 },
            { id: 'history', label: 'Activity & Replay', icon: History },
            { id: 'notebook', label: 'Notebook', icon: BookOpen },
            { id: 'collab', label: 'Tasks & Reviews', icon: CheckSquare },
            { id: 'settings', label: 'Team & Storage', icon: Settings },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setMainView(item.id as typeof mainView)}
                className={`px-3 py-1 rounded-md font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  mainView === item.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          <div className="relative hidden sm:flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 pr-2 border-r border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowPresenceMenu((v) => !v)}
              className="inline-flex items-center gap-2 px-2 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              title="Collaborator presence and connection status"
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  wsStatus === 'connected' ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span className="whitespace-nowrap">
                {wsStatus === 'connected' ? 'Live' : 'Reconnecting'}
              </span>
              {remoteCollaborators.length > 0 && (
                <div className="flex items-center -space-x-1.5 ml-0.5">
                  {remoteCollaborators.slice(0, 4).map((m) => (
                    <span
                      key={m.clientId}
                      style={{ backgroundColor: m.user.avatarColor }}
                      className={`w-6 h-6 rounded-full text-[11px] font-semibold text-white flex items-center justify-center ring-2 ring-white dark:ring-[#0F141F] ${
                        m.status === 'idle' ? 'opacity-65' : ''
                      }`}
                    >
                      {m.user.displayName.slice(0, 1).toUpperCase()}
                    </span>
                  ))}
                </div>
              )}
            </button>

            {showPresenceMenu && (
              <div className="absolute right-0 top-full mt-2 w-80 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F141F] shadow-xl p-3 z-50 space-y-3">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-900 dark:text-white">
                  <span>Session Presence</span>
                  <span className="font-normal text-slate-500 tabular-nums">
                    {onlineMembers.length} online
                  </span>
                </div>

                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {onlineMembers.map((m) => {
                    const isSelf = m.clientId === clientIdRef.current;
                    const statusLabel =
                      m.status === 'idle'
                        ? 'Idle'
                        : m.activeFilePath
                          ? m.status === 'editing'
                            ? `Editing ${m.activeFilePath}`
                            : `Viewing ${m.activeFilePath}`
                          : 'Viewing project';
                    return (
                      <div key={m.clientId} className="flex items-center justify-between gap-2 text-xs py-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: m.user.avatarColor }}
                          />
                          <div className="min-w-0">
                            <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                              {m.user.displayName} {isSelf ? '(you)' : ''}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">{statusLabel}</div>
                          </div>
                        </div>
                        <span
                          className={`text-[11px] shrink-0 ${
                            m.status === 'idle'
                              ? 'text-amber-500'
                              : m.status === 'editing'
                                ? 'text-emerald-500'
                                : 'text-sky-500'
                          }`}
                        >
                          {m.status === 'idle' ? 'Idle' : m.status === 'editing' ? 'Editing' : 'Viewing'}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {recentlyDisconnected.length > 0 && (
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
                    <div className="text-[11px] font-medium text-slate-500">Recently Disconnected</div>
                    {recentlyDisconnected.map((d) => (
                      <div key={d.user.id} className="flex items-center justify-between text-xs text-slate-400">
                        <span className="truncate">{d.user.displayName}</span>
                        <span className="text-[11px] shrink-0">Disconnected</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleExportZip}
            title="Export branch as ZIP"
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Export</span>
          </button>

          <button
            type="button"
            onClick={() => setShowRightPanel((v) => !v)}
            title="Toggle AI Assistant"
            className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
              showRightPanel
                ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-400'
                : 'border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Assistant</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle theme"
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <div className="lg:hidden px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F141F] flex items-center gap-2 overflow-x-auto text-xs">
        {[
          { id: 'code', label: 'Code' },
          { id: 'history', label: 'Replay' },
          { id: 'notebook', label: 'Notebook' },
          { id: 'collab', label: 'Tasks & Reviews' },
          { id: 'settings', label: 'Team & Storage' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setMainView(item.id as typeof mainView)}
            className={`px-2.5 py-1 rounded whitespace-nowrap shrink-0 ${
              mainView === item.id ? 'bg-sky-600 text-white font-medium' : 'text-slate-500'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="flex-1 flex min-h-0 overflow-hidden">
        {mainView === 'code' ? (
          <>
            <aside className="w-11 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F141F] flex flex-col items-center py-2 gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (showLeftPanel && leftTab === 'explorer') setShowLeftPanel(false);
                  else {
                    setLeftTab('explorer');
                    setShowLeftPanel(true);
                  }
                }}
                title="Explorer"
                className={`p-2 rounded-lg ${
                  showLeftPanel && leftTab === 'explorer'
                    ? 'bg-sky-500/15 text-sky-500'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <FolderTree className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (showLeftPanel && leftTab === 'search') setShowLeftPanel(false);
                  else {
                    setLeftTab('search');
                    setShowLeftPanel(true);
                  }
                }}
                title="Search Project"
                className={`p-2 rounded-lg ${
                  showLeftPanel && leftTab === 'search'
                    ? 'bg-sky-500/15 text-sky-500'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Search className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (showLeftPanel && leftTab === 'versions') setShowLeftPanel(false);
                  else {
                    setLeftTab('versions');
                    setShowLeftPanel(true);
                  }
                }}
                title="Version Control & Snapshots"
                className={`p-2 rounded-lg ${
                  showLeftPanel && leftTab === 'versions'
                    ? 'bg-sky-500/15 text-sky-500'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <History className="w-4 h-4" />
              </button>

              <div className="mt-auto flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => setShowLeftPanel((v) => !v)}
                  title="Toggle Sidebar"
                  className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  <PanelLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowBottomPanel((v) => !v)}
                  title="Toggle Terminal"
                  className={`p-2 rounded-lg ${
                    showBottomPanel ? 'text-sky-500' : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <PanelBottom className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowRightPanel((v) => !v)}
                  title="Toggle Assistant"
                  className={`p-2 rounded-lg ${
                    showRightPanel ? 'text-sky-500' : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <PanelRight className="w-4 h-4" />
                </button>
              </div>
            </aside>

            {showLeftPanel && (
              <aside className="w-64 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F141F] shrink-0 overflow-hidden">
                {leftTab === 'explorer' && (
                  <ExplorerPanel
                    projectId={projectId}
                    branchId={branchId}
                    files={files}
                    deletedFiles={deletedFiles}
                    activeFileId={activeFileId}
                    canEdit={canEdit}
                    remotePresence={remoteCollaborators}
                    onOpenFile={openFile}
                    onRefreshFiles={() => loadFiles(branchId)}
                  />
                )}
                {leftTab === 'search' && (
                  <SearchPanel projectId={projectId} branchId={branchId} onOpenFile={openFile} />
                )}
                {leftTab === 'versions' && (
                  <VersionsPanel
                    projectId={projectId}
                    branchId={branchId}
                    activeFileId={activeFileId}
                    activeFilePath={activeFile?.path ?? null}
                    canEdit={canEdit}
                    onRestored={() => loadFiles(branchId)}
                  />
                )}
              </aside>
            )}

            <div className="flex-1 flex flex-col min-w-0 min-h-0">
              <div className="border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-[#0D111A] flex items-center justify-between gap-2 px-2 shrink-0">
                <div className="flex items-center overflow-x-auto min-w-0">
                  {openTabs.map((tabId) => {
                    const f = files.find((item) => item.id === tabId);
                    if (!f) return null;
                    const tabDirty = Boolean(drafts[f.id]?.dirty);
                    const isTabActive = f.id === activeFileId;
                    return (
                      <div
                        key={f.id}
                        onClick={() => openFile(f.id)}
                        className={`group px-3 py-2 text-xs font-mono flex items-center gap-2 border-r border-slate-200 dark:border-slate-800 cursor-pointer shrink-0 ${
                          isTabActive
                            ? 'bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-white font-medium'
                            : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        <span className="truncate max-w-[160px]">{f.name}</span>
                        {tabDirty && <span className="text-amber-500">●</span>}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            closeTab(f.id);
                          }}
                          className="text-slate-400 hover:text-slate-900 dark:hover:text-white"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {activeFile && (
                  <div className="flex items-center gap-1.5 py-1 shrink-0 text-xs">
                    <span className="hidden xl:inline text-slate-400 tabular-nums px-2">
                      {saveStatus} · Ln {cursorPos.line}:{cursorPos.ch}
                    </span>
                    <button
                      type="button"
                      onClick={() => editorControlsRef.current?.openFind()}
                      className="px-2 py-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                      title="Find & Replace (Cmd/Ctrl+F)"
                    >
                      Find
                    </button>
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          onClick={() => editorControlsRef.current?.formatCode()}
                          className="px-2 py-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1"
                          title="Format code"
                        >
                          <Wand2 className="w-3 h-3" />
                          <span className="hidden sm:inline">Format</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowSnapshotPrompt((v) => !v)}
                          className="px-2 py-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1"
                          title="Save named snapshot"
                        >
                          <Camera className="w-3 h-3" />
                          <span className="hidden sm:inline">Snapshot</span>
                        </button>
                        <button
                          type="button"
                          disabled={savingFileId === activeFile.id}
                          onClick={() => saveFile(activeFile.id)}
                          className={`px-2.5 py-1 rounded font-medium inline-flex items-center gap-1 ${
                            isDirty
                              ? 'bg-sky-600 hover:bg-sky-500 text-white'
                              : 'border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          <Save className="w-3 h-3" />
                          <span>Save</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {showSnapshotPrompt && (
                <form
                  onSubmit={handleQuickSnapshot}
                  className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] flex items-center gap-2 text-xs"
                >
                  <input
                    type="text"
                    autoFocus
                    required
                    value={quickSnapName}
                    onChange={(e) => setQuickSnapName(e.target.value)}
                    placeholder="Named recovery snapshot label..."
                    className="flex-1 px-2.5 py-1 rounded bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
                  />
                  <button type="submit" className="px-3 py-1 rounded bg-sky-600 text-white font-medium">
                    Capture
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSnapshotPrompt(false)}
                    className="px-2 py-1 text-slate-500"
                  >
                    Cancel
                  </button>
                </form>
              )}

              <div className="flex-1 flex flex-col min-h-0">
                {activeFile ? (
                  <CodeEditor
                    fileId={activeFile.id}
                    language={activeFile.language}
                    value={activeContent}
                    theme={theme}
                    readOnly={!canEdit}
                    remotePresence={remoteCollaborators}
                    collab={{
                      projectId,
                      branchId,
                      user,
                      canEdit,
                      onSyncStatusChange: (status) => {
                        if (status === 'reconnecting') setSaveStatus('Reconnecting CRDT...');
                        else if (status === 'synced') setSaveStatus(`Synced v${activeFile.version}`);
                      },
                    }}
                    onChange={handleEditorChange}
                    onCursorChange={handleCursorChange}
                    onDiagnosticsChange={setDiagnostics}
                    editorRefOut={editorControlsRef}
                  />
                ) : (
                  <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
                    Select a file from the Explorer or create a new file to begin coding.
                  </div>
                )}
              </div>

              {showBottomPanel && (
                <div className="h-52 flex flex-col shrink-0 border-t border-slate-200 dark:border-slate-800">
                  <div className="px-3 py-1 bg-slate-100 dark:bg-[#0F141F] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-4">
                      <button
                        type="button"
                        onClick={() => setBottomTab('terminal')}
                        className={`font-medium ${
                          bottomTab === 'terminal' ? 'text-sky-600 dark:text-sky-400' : 'text-slate-500'
                        }`}
                      >
                        Terminal
                      </button>
                      <button
                        type="button"
                        onClick={() => setBottomTab('problems')}
                        className={`font-medium inline-flex items-center gap-1 ${
                          bottomTab === 'problems' ? 'text-sky-600 dark:text-sky-400' : 'text-slate-500'
                        }`}
                      >
                        <span>Diagnostics ({diagnostics.length})</span>
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowBottomPanel(false)}
                      className="text-slate-400 hover:text-slate-900 dark:hover:text-white"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex-1 min-h-0">
                    {bottomTab === 'terminal' ? (
                      <TerminalPanel
                        projectName={meta.project.name}
                        activeBranch={activeBranch}
                        branches={meta.branches}
                        files={files}
                        onOpenFile={openFile}
                      />
                    ) : (
                      <div className="h-full overflow-y-auto p-3 bg-white dark:bg-[#0B0F17] text-xs">
                        {diagnostics.length === 0 ? (
                          <p className="text-slate-500">No syntax errors detected in active file.</p>
                        ) : (
                          diagnostics.map((d, idx) => (
                            <div key={idx} className="py-1 flex items-center gap-2 text-rose-500 font-mono">
                              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                              <span>Ln {d.line}: {d.message}</span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {showRightPanel && (
              <aside className="w-80 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F141F] shrink-0 overflow-hidden">
                <AssistantPanel
                  projectId={projectId}
                  branchId={branchId}
                  activeFileId={activeFile?.id ?? null}
                  activeFilePath={activeFile?.path ?? null}
                  canEdit={canEdit}
                  onApplyProposedCode={(code) => {
                    if (!activeFile) return;
                    if (editorControlsRef.current) {
                      editorControlsRef.current.setContent(code);
                    } else {
                      handleEditorChange(code);
                    }
                  }}
                />
              </aside>
            )}
          </>
        ) : mainView === 'history' ? (
          <div className="flex-1 min-w-0 overflow-hidden">
            <ActivityReplayPanel
              projectId={projectId}
              branchId={branchId}
              members={meta.members}
              theme={theme}
              canEdit={canEdit}
              onRestored={() => {
                loadFiles(branchId);
                loadProjectMeta();
              }}
            />
          </div>
        ) : mainView === 'notebook' ? (
          <div className="flex-1 min-w-0 overflow-hidden">
            <NotebookPanel
              projectId={projectId}
              user={user}
              myRole={meta.myRole}
              files={files}
              activeFilePath={activeFile?.path ?? null}
              activeCursorLine={cursorPos.line}
            />
          </div>
        ) : mainView === 'collab' ? (
          <div className="flex-1 min-w-0 overflow-hidden">
            <CollabTasksReviewsPanel
              projectId={projectId}
              branchId={branchId}
              myRole={meta.myRole}
              members={meta.members}
              files={files}
              activeFile={activeFile}
              currentEditorContent={activeContent}
              onFilesChanged={() => loadFiles(branchId)}
            />
          </div>
        ) : (
          <div className="flex-1 min-w-0 overflow-hidden">
            <MembersSettingsPanel
              projectId={projectId}
              projectName={meta.project.name}
              projectDescription={meta.project.description}
              projectVisibility={meta.project.visibility}
              user={user}
              myRole={meta.myRole}
              members={meta.members}
              invitations={meta.invitations}
              onRefreshProject={loadProjectMeta}
              onProjectDeleted={onBackToDashboard}
            />
          </div>
        )}
      </div>

      {conflict && (
        <ConflictModal
          conflict={conflict}
          onCancel={() => setConflict(null)}
          onResolve={async (resolved) => {
            await saveFile(conflict.fileId, resolved, true, 'Resolved concurrent edit conflict');
            setConflict(null);
          }}
        />
      )}

      {showBranchModal && (
        <BranchModal
          projectId={projectId}
          branches={meta.branches}
          activeBranchId={branchId}
          canEdit={canEdit}
          onSelectBranch={(nextBranchId) => {
            setBranchId(nextBranchId);
            setOpenTabs([]);
            setActiveFileId(null);
          }}
          onBranchesChanged={loadProjectMeta}
          onClose={() => setShowBranchModal(false)}
        />
      )}
    </div>
  );
};
