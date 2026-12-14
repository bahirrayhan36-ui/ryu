import React, { useEffect, useState } from 'react';
import { CheckSquare, GitPullRequest, Plus, Check, X, MessageSquare } from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../../lib/api';
import type { FileItem, ProjectMember, ProjectRole, SuggestionItem, TaskItem } from '../../types';

interface CollabTasksReviewsPanelProps {
  projectId: string;
  branchId: string;
  myRole: ProjectRole;
  members: ProjectMember[];
  files: FileItem[];
  activeFile: FileItem | null;
  currentEditorContent: string;
  onFilesChanged: () => Promise<void>;
}

export const CollabTasksReviewsPanel: React.FC<CollabTasksReviewsPanelProps> = ({
  projectId,
  branchId,
  myRole,
  members,
  files,
  activeFile,
  currentEditorContent,
  onFilesChanged,
}) => {
  const [subTab, setSubTab] = useState<'tasks' | 'reviews'>('tasks');
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [suggestions, setSuggestions] = useState<SuggestionItem[]>([]);

  // New task form
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskPriority, setTaskPriority] = useState<'low' | 'medium' | 'high' | 'urgent'>('medium');
  const [taskAssignee, setTaskAssignee] = useState('');

  // New suggestion form
  const [showPropose, setShowPropose] = useState(false);
  const [suggFileId, setSuggFileId] = useState(activeFile?.id ?? '');
  const [suggTitle, setSuggTitle] = useState('');
  const [suggDesc, setSuggDesc] = useState('');
  const [suggCode, setSuggCode] = useState(currentEditorContent);
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [statusError, setStatusError] = useState<string | null>(null);

  const canEdit = myRole === 'owner' || myRole === 'admin' || myRole === 'editor';
  const canReview = myRole !== 'viewer';

  const loadData = async () => {
    const [tRes, sRes] = await Promise.all([
      apiRequest<{ tasks: TaskItem[] }>(`/api/projects/${projectId}/tasks`),
      apiRequest<{ suggestions: SuggestionItem[] }>(`/api/projects/${projectId}/suggestions`),
    ]);
    setTasks(tRes.tasks);
    setSuggestions(sRes.suggestions);
  };

  useEffect(() => {
    loadData();
  }, [projectId]);

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    setStatusError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/tasks`, {
        method: 'POST',
        body: JSON.stringify({
          title: taskTitle.trim(),
          description: taskDesc.trim(),
          priority: taskPriority,
          assigneeId: taskAssignee || null,
          linkedFilePath: activeFile?.path ?? null,
        }),
      });
      setTaskTitle('');
      setTaskDesc('');
      await loadData();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to create task.');
    }
  };

  const handleUpdateTaskStatus = async (taskId: string, status: TaskItem['status']) => {
    await apiRequest(`/api/projects/${projectId}/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await loadData();
  };

  const handleOpenPropose = () => {
    const target = activeFile ?? files.find((f) => !f.is_folder) ?? null;
    setSuggFileId(target?.id ?? '');
    setSuggCode(target && target.id === activeFile?.id ? currentEditorContent : target?.content ?? '');
    setShowPropose(true);
  };

  const handleCreateSuggestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!suggTitle.trim() || !suggFileId) return;
    setStatusError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/suggestions`, {
        method: 'POST',
        body: JSON.stringify({
          fileId: suggFileId,
          branchId,
          title: suggTitle.trim(),
          description: suggDesc.trim(),
          proposedContent: suggCode,
        }),
      });
      setSuggTitle('');
      setSuggDesc('');
      setShowPropose(false);
      await loadData();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to submit suggestion.');
    }
  };

  const handleAddComment = async (suggestionId: string) => {
    const body = (commentDrafts[suggestionId] ?? '').trim();
    if (!body) return;
    await apiRequest(`/api/projects/${projectId}/suggestions/${suggestionId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
    setCommentDrafts((prev) => ({ ...prev, [suggestionId]: '' }));
    await loadData();
  };

  const handleDecision = async (suggestionId: string, action: 'approve' | 'reject' | 'apply') => {
    setStatusError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/suggestions/${suggestionId}/decision`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await loadData();
      if (action === 'apply') {
        await onFilesChanged();
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Review action failed.');
    }
  };

  return (
    <div className="h-full flex flex-col bg-white dark:bg-[#0F141F]">
      <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setSubTab('tasks')}
            className={`text-xs font-semibold pb-1 border-b-2 inline-flex items-center gap-1.5 ${
              subTab === 'tasks'
                ? 'border-sky-500 text-slate-900 dark:text-white'
                : 'border-transparent text-slate-500'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            <span>Tasks ({tasks.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('reviews')}
            className={`text-xs font-semibold pb-1 border-b-2 inline-flex items-center gap-1.5 ${
              subTab === 'reviews'
                ? 'border-sky-500 text-slate-900 dark:text-white'
                : 'border-transparent text-slate-500'
            }`}
          >
            <GitPullRequest className="w-3.5 h-3.5" />
            <span>Code Suggestions & Reviews ({suggestions.length})</span>
          </button>
        </div>

        {subTab === 'reviews' && canReview && (
          <button
            type="button"
            onClick={handleOpenPropose}
            className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Propose Code Change</span>
          </button>
        )}
      </div>

      {statusError && (
        <div className="mx-5 mt-3 p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 text-xs text-red-600 dark:text-red-300">
          {statusError}
        </div>
      )}

      {subTab === 'tasks' ? (
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {canEdit && (
            <form
              onSubmit={handleCreateTask}
              className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] space-y-3"
            >
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <input
                  type="text"
                  required
                  value={taskTitle}
                  onChange={(e) => setTaskTitle(e.target.value)}
                  placeholder="Task title..."
                  className="md:col-span-2 px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800"
                />
                <select
                  value={taskPriority}
                  onChange={(e) => setTaskPriority(e.target.value as TaskItem['priority'])}
                  className="px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800"
                >
                  <option value="low">Low Priority</option>
                  <option value="medium">Medium Priority</option>
                  <option value="high">High Priority</option>
                  <option value="urgent">Urgent</option>
                </select>
                <select
                  value={taskAssignee}
                  onChange={(e) => setTaskAssignee(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800"
                >
                  <option value="">Unassigned</option>
                  {members.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.display_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={taskDesc}
                  onChange={(e) => setTaskDesc(e.target.value)}
                  placeholder="Optional details or acceptance criteria..."
                  className="flex-1 px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800"
                />
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium whitespace-nowrap"
                >
                  Create Task
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {(['todo', 'in_progress', 'review', 'done'] as const).map((col) => {
              const colTasks = tasks.filter((t) => t.status === col);
              return (
                <div key={col} className="space-y-2.5">
                  <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between pb-1 border-b border-slate-200 dark:border-slate-800">
                    <span className="capitalize">{col.replace('_', ' ')}</span>
                    <span className="tabular-nums">{colTasks.length}</span>
                  </div>
                  {colTasks.map((t) => (
                    <div
                      key={t.id}
                      className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17] space-y-2 text-xs"
                    >
                      <div className="font-medium text-slate-900 dark:text-slate-100">{t.title}</div>
                      {t.description && (
                        <p className="text-slate-500 dark:text-slate-400">{t.description}</p>
                      )}
                      <div className="text-slate-500 flex flex-wrap items-center gap-1.5 tabular-nums">
                        <span className="capitalize">{t.priority}</span>
                        <span>·</span>
                        <span>{t.assignee_name ?? 'Unassigned'}</span>
                      </div>
                      {canEdit && (
                        <select
                          value={t.status}
                          onChange={(e) =>
                            handleUpdateTaskStatus(t.id, e.target.value as TaskItem['status'])
                          }
                          className="w-full px-2 py-1 rounded bg-slate-50 dark:bg-[#111827] border border-slate-200 dark:border-slate-800 text-xs"
                        >
                          <option value="todo">To Do</option>
                          <option value="in_progress">In Progress</option>
                          <option value="review">In Review</option>
                          <option value="done">Done</option>
                        </select>
                      )}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {showPropose && (
            <form
              onSubmit={handleCreateSuggestion}
              className="p-4 rounded-xl border border-sky-500/40 bg-slate-50 dark:bg-[#0B0F17] space-y-3"
            >
              <div className="text-xs font-semibold">
                Propose Change Without Modifying Branch Directly
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <select
                  value={suggFileId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSuggFileId(id);
                    const f = files.find((item) => item.id === id);
                    if (f) setSuggCode(f.content);
                  }}
                  className="px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 font-mono"
                >
                  {files
                    .filter((f) => !f.is_folder)
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.path}
                      </option>
                    ))}
                </select>
                <input
                  type="text"
                  required
                  value={suggTitle}
                  onChange={(e) => setSuggTitle(e.target.value)}
                  placeholder="Summary of proposed change..."
                  className="px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800"
                />
              </div>
              <input
                type="text"
                value={suggDesc}
                onChange={(e) => setSuggDesc(e.target.value)}
                placeholder="Rationale for reviewers..."
                className="w-full px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800"
              />
              <textarea
                rows={8}
                value={suggCode}
                onChange={(e) => setSuggCode(e.target.value)}
                className="w-full p-3 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 font-mono"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowPropose(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-medium"
                >
                  Submit for Review
                </button>
              </div>
            </form>
          )}

          {suggestions.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No code suggestions or review threads yet.
            </div>
          ) : (
            <div className="space-y-4">
              {suggestions.map((s) => (
                <div
                  key={s.id}
                  className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17]/70 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold">{s.title}</div>
                      <div className="text-xs text-slate-500 tabular-nums">
                        <span className="font-mono text-sky-600 dark:text-sky-400">{s.file_path}</span> · Proposed by{' '}
                        {s.author_name} · {formatRelativeTime(s.created_at)} · Status:{' '}
                        <span className="font-medium capitalize text-slate-700 dark:text-slate-200">{s.status}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {canReview && s.status === 'open' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleDecision(s.id, 'approve')}
                            className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs inline-flex items-center gap-1"
                          >
                            <Check className="w-3 h-3" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDecision(s.id, 'reject')}
                            className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs inline-flex items-center gap-1"
                          >
                            <X className="w-3 h-3" />
                            <span>Reject</span>
                          </button>
                        </>
                      )}
                      {canEdit && (s.status === 'open' || s.status === 'approved') && (
                        <button
                          type="button"
                          onClick={() => handleDecision(s.id, 'apply')}
                          className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
                        >
                          Apply to File
                        </button>
                      )}
                    </div>
                  </div>

                  {s.description && <p className="text-xs text-slate-600 dark:text-slate-300">{s.description}</p>}

                  <pre className="p-3 rounded-lg bg-slate-50 dark:bg-[#111827] border border-slate-200 dark:border-slate-800 text-xs font-mono overflow-x-auto max-h-56">
                    {s.patch}
                  </pre>

                  <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                    {s.comments.map((c) => (
                      <div key={c.id} className="text-xs flex items-start gap-2">
                        <MessageSquare className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                        <div>
                          <span className="font-medium">{c.author_name}: </span>
                          <span className="text-slate-600 dark:text-slate-300">{c.body}</span>
                        </div>
                      </div>
                    ))}
                    {canReview && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleAddComment(s.id);
                        }}
                        className="flex gap-2 pt-1"
                      >
                        <input
                          type="text"
                          value={commentDrafts[s.id] ?? ''}
                          onChange={(e) =>
                            setCommentDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))
                          }
                          placeholder="Add review comment..."
                          className="flex-1 px-2.5 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-[#111827] border border-slate-200 dark:border-slate-800"
                        />
                        <button
                          type="submit"
                          className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-800 text-xs font-medium"
                        >
                          Comment
                        </button>
                      </form>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
