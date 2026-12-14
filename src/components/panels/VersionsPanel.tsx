import React, { useEffect, useState } from 'react';
import { History, Camera, RotateCcw, FileDiff } from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../../lib/api';
import type { ActivityEvent, SnapshotSummary } from '../../types';

interface VersionsPanelProps {
  projectId: string;
  branchId: string;
  activeFileId: string | null;
  activeFilePath: string | null;
  canEdit: boolean;
  onRestored: () => Promise<void>;
}

interface SnapshotInspectResponse {
  snapshot: SnapshotSummary;
  files: Array<{ path: string; is_folder: number; content: string }>;
  diffsSinceSnapshot: Array<{ path: string; status: string; patch: string }>;
}

export const VersionsPanel: React.FC<VersionsPanelProps> = ({
  projectId,
  branchId,
  activeFileId,
  activeFilePath,
  canEdit,
  onRestored,
}) => {
  const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([]);
  const [fileEvents, setFileEvents] = useState<ActivityEvent[]>([]);
  const [snapName, setSnapName] = useState('');
  const [snapDesc, setSnapDesc] = useState('');
  const [inspected, setInspected] = useState<SnapshotInspectResponse | null>(null);
  const [tab, setTab] = useState<'snapshots' | 'file_history'>('snapshots');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadSnapshots = async () => {
    const res = await apiRequest<{ snapshots: SnapshotSummary[] }>(
      `/api/projects/${projectId}/snapshots?branchId=${encodeURIComponent(branchId)}`
    );
    setSnapshots(res.snapshots);
  };

  const loadFileHistory = async () => {
    if (!activeFileId) {
      setFileEvents([]);
      return;
    }
    const res = await apiRequest<{ events: ActivityEvent[] }>(
      `/api/projects/${projectId}/files/${activeFileId}/history`
    );
    setFileEvents(res.events);
  };

  useEffect(() => {
    loadSnapshots();
  }, [projectId, branchId]);

  useEffect(() => {
    loadFileHistory();
  }, [projectId, activeFileId]);

  const handleCreateSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapName.trim()) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await apiRequest(`/api/projects/${projectId}/snapshots`, {
        method: 'POST',
        body: JSON.stringify({
          branchId,
          name: snapName.trim(),
          description: snapDesc.trim(),
        }),
      });
      setSnapName('');
      setSnapDesc('');
      await loadSnapshots();
      setStatusMsg('Named snapshot created.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to create snapshot.');
    } finally {
      setBusy(false);
    }
  };

  const handleInspect = async (snapshotId: string) => {
    const res = await apiRequest<SnapshotInspectResponse>(
      `/api/projects/${projectId}/snapshots/${snapshotId}`
    );
    setInspected(res);
  };

  const handleRestore = async (snapshotId: string) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      await apiRequest(`/api/projects/${projectId}/snapshots/${snapshotId}/restore`, {
        method: 'POST',
      });
      setInspected(null);
      await Promise.all([loadSnapshots(), onRestored()]);
      setStatusMsg('Restored snapshot safely (pre-restore checkpoint preserved).');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Restore failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">Version Control</span>
        <div className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-900 rounded-md text-xs">
          <button
            type="button"
            onClick={() => setTab('snapshots')}
            className={`px-2 py-0.5 rounded ${
              tab === 'snapshots' ? 'bg-white dark:bg-slate-800 font-medium' : 'text-slate-500'
            }`}
          >
            Snapshots
          </button>
          <button
            type="button"
            onClick={() => setTab('file_history')}
            className={`px-2 py-0.5 rounded ${
              tab === 'file_history' ? 'bg-white dark:bg-slate-800 font-medium' : 'text-slate-500'
            }`}
          >
            File
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="mx-2.5 mt-2 p-2 rounded bg-sky-500/10 border border-sky-500/30 text-xs text-sky-600 dark:text-sky-300">
          {statusMsg}
        </div>
      )}

      {tab === 'snapshots' ? (
        <div className="flex-1 overflow-y-auto p-2.5 space-y-3">
          {canEdit && (
            <form onSubmit={handleCreateSnapshot} className="space-y-2 pb-3 border-b border-slate-200 dark:border-slate-800">
              <input
                type="text"
                value={snapName}
                onChange={(e) => setSnapName(e.target.value)}
                placeholder="Snapshot name (e.g. Pre-refactor v1)"
                className="w-full px-2.5 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
              />
              <input
                type="text"
                value={snapDesc}
                onChange={(e) => setSnapDesc(e.target.value)}
                placeholder="Optional change description..."
                className="w-full px-2.5 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
              />
              <button
                type="submit"
                disabled={busy || !snapName.trim()}
                className="w-full py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Save Named Snapshot</span>
              </button>
            </form>
          )}

          <div className="space-y-2">
            {snapshots.map((s) => (
              <div
                key={s.id}
                className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17]/60 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-medium leading-snug">{s.name}</div>
                  <span className="text-xs text-slate-400 shrink-0">
                    {s.is_auto ? 'Auto' : 'Manual'}
                  </span>
                </div>
                {s.description && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">{s.description}</p>
                )}
                <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {s.created_by_name} · {s.fileCount} files · {formatRelativeTime(s.created_at)}
                </div>
                <div className="flex items-center gap-3 pt-1 text-xs">
                  <button
                    type="button"
                    onClick={() => handleInspect(s.id)}
                    className="text-sky-600 dark:text-sky-400 hover:underline inline-flex items-center gap-1"
                  >
                    <FileDiff className="w-3 h-3" />
                    <span>Compare</span>
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRestore(s.id)}
                      className="text-amber-600 dark:text-amber-400 hover:underline inline-flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Restore</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
          {!activeFilePath ? (
            <p className="text-xs text-slate-500 p-2">Select a file in the editor to view its version history.</p>
          ) : fileEvents.length === 0 ? (
            <p className="text-xs text-slate-500 p-2">No recorded edits for {activeFilePath}.</p>
          ) : (
            <>
              <div className="text-xs font-mono text-sky-500 px-1 truncate">{activeFilePath}</div>
              {fileEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1 text-xs"
                >
                  <div className="font-medium">{ev.summary}</div>
                  <div className="text-slate-500 tabular-nums">
                    {ev.actor_name} · {formatRelativeTime(ev.created_at)}
                  </div>
                  {ev.commit_message && (
                    <pre className="mt-1 p-2 rounded bg-slate-50 dark:bg-[#0B0F17] font-mono text-[11px] overflow-x-auto">
                      {ev.commit_message}
                    </pre>
                  )}
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {inspected && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl max-w-4xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-sky-500" />
                <h3 className="font-display text-sm font-semibold">
                  Snapshot Comparison — {inspected.snapshot.name}
                </h3>
              </div>
              <div className="flex items-center gap-3">
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => handleRestore(inspected.snapshot.id)}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium"
                  >
                    Restore This Version
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInspected(null)}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  Close
                </button>
              </div>
            </div>
            <div className="p-6 overflow-y-auto space-y-4">
              {inspected.diffsSinceSnapshot.length === 0 ? (
                <p className="text-xs text-slate-500">Current branch matches this snapshot with zero differences.</p>
              ) : (
                inspected.diffsSinceSnapshot.map((d) => (
                  <div key={d.path} className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                    <div className="px-3 py-2 bg-slate-50 dark:bg-slate-900 flex items-center justify-between text-xs">
                      <span className="font-mono font-medium">{d.path}</span>
                      <span className="text-slate-500">{d.status.replace(/_/g, ' ')}</span>
                    </div>
                    <pre className="p-3 text-xs font-mono overflow-x-auto bg-white dark:bg-[#0B0F17]">
                      {d.patch}
                    </pre>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
