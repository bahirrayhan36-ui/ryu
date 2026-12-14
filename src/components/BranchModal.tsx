import React, { useEffect, useState } from 'react';
import { GitBranch, GitMerge, AlertTriangle, Plus } from 'lucide-react';
import { apiRequest, ApiError } from '../lib/api';
import type { Branch } from '../types';

interface BranchModalProps {
  projectId: string;
  branches: Branch[];
  activeBranchId: string;
  canEdit: boolean;
  onSelectBranch: (branchId: string) => void;
  onBranchesChanged: () => Promise<void>;
  onClose: () => void;
}

interface CompareChange {
  path: string;
  status: string;
  patch: string;
}

interface MergeConflictItem {
  path: string;
  sourceContent: string;
  targetContent: string;
  mergedWithMarkers: string;
}

export const BranchModal: React.FC<BranchModalProps> = ({
  projectId,
  branches,
  activeBranchId,
  canEdit,
  onSelectBranch,
  onBranchesChanged,
  onClose,
}) => {
  const [newBranchName, setNewBranchName] = useState('');
  const [sourceBranchId, setSourceBranchId] = useState(activeBranchId);
  const [targetBranchId, setTargetBranchId] = useState(branches.find((b) => b.is_default)?.id ?? activeBranchId);
  const [changes, setChanges] = useState<CompareChange[]>([]);
  const [conflicts, setConflicts] = useState<MergeConflictItem[]>([]);
  const [resolutions, setResolutions] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!sourceBranchId || !targetBranchId || sourceBranchId === targetBranchId) {
      setChanges([]);
      return;
    }
    apiRequest<{ changes: CompareChange[] }>(
      `/api/projects/${projectId}/branches/${sourceBranchId}/compare/${targetBranchId}`
    )
      .then((res) => setChanges(res.changes))
      .catch(() => setChanges([]));
  }, [projectId, sourceBranchId, targetBranchId]);

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBranchName.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiRequest<{ branch: Branch }>(`/api/projects/${projectId}/branches`, {
        method: 'POST',
        body: JSON.stringify({ name: newBranchName.trim(), sourceBranchId: activeBranchId }),
      });
      setNewBranchName('');
      await onBranchesChanged();
      onSelectBranch(res.branch.id);
      setMessage({ type: 'ok', text: `Created and switched to branch "${res.branch.name}".` });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to create branch.' });
    } finally {
      setBusy(false);
    }
  };

  const handleMerge = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiRequest<{ ok: true; mergedCount: number }>(
        `/api/projects/${projectId}/branches/${sourceBranchId}/merge`,
        {
          method: 'POST',
          body: JSON.stringify({
            targetBranchId,
            resolutions: Object.keys(resolutions).length > 0 ? resolutions : undefined,
          }),
        }
      );
      setConflicts([]);
      setResolutions({});
      await onBranchesChanged();
      onSelectBranch(targetBranchId);
      setMessage({ type: 'ok', text: `Merged successfully (${res.mergedCount} files updated).` });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data && typeof err.data === 'object') {
        const payload = err.data as { conflicts?: MergeConflictItem[] };
        if (payload.conflicts) {
          setConflicts(payload.conflicts);
          const initRes: Record<string, string> = {};
          for (const c of payload.conflicts) {
            initRes[c.path] = c.mergedWithMarkers;
          }
          setResolutions(initRes);
          setMessage({ type: 'err', text: 'Merge conflicts detected. Resolve each file below before completing merge.' });
          return;
        }
      }
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Merge failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-sky-500" />
            <h2 className="font-display text-base font-semibold">Branches, Compare & Merge</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            Close
          </button>
        </div>

        <div className="p-6 flex-1 overflow-y-auto space-y-6">
          {message && (
            <div
              className={`p-3 rounded-lg text-xs border ${
                message.type === 'err'
                  ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
                  : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {message.text}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-3">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">Switch Branch</h3>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                {branches.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      onSelectBranch(b.id);
                      onClose();
                    }}
                    className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                      b.id === activeBranchId ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400 font-medium' : ''
                    }`}
                  >
                    <span className="font-mono">{b.name}</span>
                    <span className="text-slate-400">
                      {b.is_default ? 'default' : ''} {b.id === activeBranchId ? '· active' : ''}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {canEdit && (
              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Create Experiment Branch
                </h3>
                <form onSubmit={handleCreateBranch} className="space-y-3">
                  <input
                    type="text"
                    value={newBranchName}
                    onChange={(e) => setNewBranchName(e.target.value)}
                    placeholder="feature/auth-hardening"
                    className="w-full px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono"
                  />
                  <button
                    type="submit"
                    disabled={busy || !newBranchName.trim()}
                    className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Branch from current</span>
                  </button>
                </form>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-500">Compare / Merge</span>
                <select
                  value={sourceBranchId}
                  onChange={(e) => setSourceBranchId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <span>→</span>
                <select
                  value={targetBranchId}
                  onChange={(e) => setTargetBranchId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              {canEdit && sourceBranchId !== targetBranchId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleMerge}
                  className="px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  <span>{conflicts.length > 0 ? 'Complete Merge with Resolutions' : 'Merge Branches'}</span>
                </button>
              )}
            </div>

            {conflicts.length > 0 && (
              <div className="space-y-4">
                {conflicts.map((c) => (
                  <div key={c.path} className="border border-amber-500/40 rounded-lg p-4 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-amber-500">
                      <AlertTriangle className="w-4 h-4" />
                      <span className="font-mono">{c.path}</span>
                    </div>
                    <textarea
                      rows={8}
                      value={resolutions[c.path] ?? c.mergedWithMarkers}
                      onChange={(e) => setResolutions((prev) => ({ ...prev, [c.path]: e.target.value }))}
                      className="w-full p-2.5 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono text-xs"
                    />
                  </div>
                ))}
              </div>
            )}

            {sourceBranchId === targetBranchId ? (
              <p className="text-xs text-slate-500">Select two different branches to compare changes.</p>
            ) : changes.length === 0 ? (
              <p className="text-xs text-slate-500">Selected branches have identical file contents.</p>
            ) : (
              <div className="space-y-3">
                {changes.map((c) => (
                  <div key={c.path} className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                    <div className="px-3 py-2 bg-slate-50 dark:bg-slate-900/60 flex items-center justify-between text-xs">
                      <span className="font-mono font-medium">{c.path}</span>
                      <span className="text-slate-500 capitalize">{c.status}</span>
                    </div>
                    <pre className="p-3 text-xs font-mono overflow-x-auto bg-white dark:bg-[#0B0F17] text-slate-700 dark:text-slate-300">
                      {c.patch}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
