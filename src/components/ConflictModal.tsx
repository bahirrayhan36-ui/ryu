import React, { useState } from 'react';
import { AlertTriangle, Check, GitMerge } from 'lucide-react';
import type { ConflictPayload } from '../types';

interface ConflictModalProps {
  conflict: ConflictPayload;
  onResolve: (resolvedContent: string) => Promise<void>;
  onCancel: () => void;
}

export const ConflictModal: React.FC<ConflictModalProps> = ({ conflict, onResolve, onCancel }) => {
  const defaultMerged =
    conflict.autoMergedContent ??
    `<<<<<<< Your Local Edits (based on v${conflict.baseVersion})\n${conflict.clientContent}\n=======\n${conflict.serverContent}\n>>>>>>> ${conflict.serverUpdatedBy} (v${conflict.serverVersion})`;

  const [mergedDraft, setMergedDraft] = useState(defaultMerged);
  const [submitting, setSubmitting] = useState(false);

  const handleSave = async (content: string) => {
    setSubmitting(true);
    try {
      await onResolve(content);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0" />
            <div>
              <h2 className="font-display text-base font-semibold">
                Save Conflict Detected — {conflict.path}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {conflict.serverUpdatedBy} saved v{conflict.serverVersion} while you edited from v{conflict.baseVersion}. Choose how to preserve both changes.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            Dismiss
          </button>
        </div>

        <div className="p-6 flex-1 overflow-y-auto space-y-4">
          {conflict.autoMergedContent && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between gap-4 text-xs">
              <span className="text-emerald-800 dark:text-emerald-200">
                Changes do not overlap. An automatic 3-way merge has been prepared below.
              </span>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleSave(conflict.autoMergedContent!)}
                className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-medium inline-flex items-center gap-1.5 shrink-0"
              >
                <GitMerge className="w-3.5 h-3.5" />
                <span>Accept Auto-Merge</span>
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">Your Local Version (from v{conflict.baseVersion})</span>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleSave(conflict.clientContent)}
                  className="text-sky-600 dark:text-sky-400 hover:underline font-medium"
                >
                  Keep Mine
                </button>
              </div>
              <pre className="p-3 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs font-mono overflow-auto max-h-48">
                {conflict.clientContent}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">
                  {conflict.serverUpdatedBy}&apos;s Saved Version (v{conflict.serverVersion})
                </span>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleSave(conflict.serverContent)}
                  className="text-sky-600 dark:text-sky-400 hover:underline font-medium"
                >
                  Accept Theirs
                </button>
              </div>
              <pre className="p-3 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-xs font-mono overflow-auto max-h-48">
                {conflict.serverContent}
              </pre>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium">
              Merged Resolution Editor (edit below and save final resolved file)
            </label>
            <textarea
              rows={10}
              value={mergedDraft}
              onChange={(e) => setMergedDraft(e.target.value)}
              className="w-full p-3 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => handleSave(mergedDraft)}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Save Resolved File</span>
          </button>
        </div>
      </div>
    </div>
  );
};
