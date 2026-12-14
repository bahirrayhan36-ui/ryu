import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Clock,
  Filter,
  FileText,
  History,
  GitCompare,
  RotateCcw,
  MessageSquarePlus,
  Camera,
  ChevronLeft,
  ChevronRight,
  Eye,
  X,
} from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../../lib/api';
import type {
  ActivityEvent,
  ActivityPagination,
  NoteItem,
  ProjectMember,
  ReplayCompareResponse,
  ReplayFrame,
  ReplaySnapshotMarker,
  RestorePreviewResponse,
} from '../../types';
import { CodeEditor } from '../CodeEditor';

interface ActivityReplayPanelProps {
  projectId: string;
  branchId: string;
  members: ProjectMember[];
  theme?: 'dark' | 'light';
  canEdit?: boolean;
  onRestored?: () => void;
}

function renderColorCodedPatch(patch: string) {
  if (!patch.trim()) {
    return <p className="text-xs text-slate-500">No textual line differences.</p>;
  }
  const lines = patch.split('\n');
  return (
    <pre className="font-mono text-xs leading-relaxed overflow-x-auto">
      {lines.map((line, i) => {
        let cls = 'text-slate-700 dark:text-slate-300';
        if (line.startsWith('+') && !line.startsWith('+++')) {
          cls = 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 block px-2';
        } else if (line.startsWith('-') && !line.startsWith('---')) {
          cls = 'bg-rose-500/12 text-rose-700 dark:text-rose-300 block px-2';
        } else if (line.startsWith('@@')) {
          cls = 'text-sky-600 dark:text-sky-400 font-semibold block px-2 pt-1';
        } else {
          cls = 'text-slate-600 dark:text-slate-400 block px-2';
        }
        return (
          <span key={i} className={cls}>
            {line || ' '}
          </span>
        );
      })}
    </pre>
  );
}

export const ActivityReplayPanel: React.FC<ActivityReplayPanelProps> = ({
  projectId,
  branchId,
  members,
  theme = 'dark',
  canEdit = false,
  onRestored,
}) => {
  const [mode, setMode] = useState<'timeline' | 'replay'>('timeline');
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [pagination, setPagination] = useState<ActivityPagination>({
    page: 1,
    limit: 30,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Filters
  const [actorFilter, setActorFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [fileFilter, setFileFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Replay state
  const [frames, setFrames] = useState<ReplayFrame[]>([]);
  const [replayNotes, setReplayNotes] = useState<NoteItem[]>([]);
  const [snapshots, setSnapshots] = useState<ReplaySnapshotMarker[]>([]);
  const [stepIdx, setStepIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedReplayFile, setSelectedReplayFile] = useState<string | null>(null);
  const [replayViewTab, setReplayViewTab] = useState<'diff' | 'editor' | 'compare'>('diff');

  // Comparison state
  const [compareData, setCompareData] = useState<ReplayCompareResponse | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);

  // Restore preview modal state
  const [restorePreview, setRestorePreview] = useState<RestorePreviewResponse | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreFeedback, setRestoreFeedback] = useState<string | null>(null);

  // Event-linked note composer
  const [showNoteForm, setShowNoteForm] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteCategory, setNoteCategory] = useState('architecture');
  const [noteBusy, setNoteBusy] = useState(false);

  const loadTimeline = useCallback(
    async (targetPage = 1) => {
      const params = new URLSearchParams();
      params.set('page', String(targetPage));
      params.set('limit', '30');
      if (actorFilter) params.set('actorId', actorFilter);
      if (actionFilter) params.set('actionType', actionFilter);
      if (fileFilter.trim()) params.set('filePath', fileFilter.trim());
      if (fromDate) params.set('fromDate', fromDate);
      if (toDate) params.set('toDate', toDate);

      const res = await apiRequest<{ events: ActivityEvent[]; pagination: ActivityPagination }>(
        `/api/projects/${projectId}/activity?${params.toString()}`
      );
      setEvents(res.events);
      if (res.pagination) setPagination(res.pagination);
    },
    [projectId, actorFilter, actionFilter, fileFilter, fromDate, toDate]
  );

  const loadReplay = useCallback(
    async (focusEventId?: string) => {
      const res = await apiRequest<{
        frames: ReplayFrame[];
        notes: NoteItem[];
        snapshots: ReplaySnapshotMarker[];
      }>(`/api/projects/${projectId}/replay?branchId=${encodeURIComponent(branchId)}`);
      setFrames(res.frames);
      setReplayNotes(res.notes);
      setSnapshots(res.snapshots ?? []);

      if (focusEventId) {
        const idx = res.frames.findIndex((f) => f.event.id === focusEventId);
        if (idx >= 0) {
          setStepIdx(idx);
          return;
        }
      }
      setStepIdx((prev) => {
        if (res.frames.length === 0) return 0;
        return Math.min(prev || res.frames.length - 1, res.frames.length - 1);
      });
    },
    [projectId, branchId]
  );

  useEffect(() => {
    if (mode === 'timeline') {
      loadTimeline(1);
    } else {
      loadReplay();
    }
  }, [mode, projectId, branchId, actorFilter, actionFilter, fromDate, toDate]);

  useEffect(() => {
    if (!playing || frames.length === 0) return;
    const timer = window.setInterval(() => {
      setStepIdx((prev) => {
        if (prev >= frames.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 1400);
    return () => window.clearInterval(timer);
  }, [playing, frames.length]);

  const currentFrame = frames[stepIdx];

  const activeReplayFile = useMemo(() => {
    if (!currentFrame) return undefined;
    return (
      currentFrame.filesAtStep.find((f) => f.path === selectedReplayFile) ??
      currentFrame.filesAtStep.find((f) => f.path === currentFrame.event.target_path) ??
      currentFrame.filesAtStep[0]
    );
  }, [currentFrame, selectedReplayFile]);

  // Load historical vs current comparison when compare tab is active
  useEffect(() => {
    if (mode !== 'replay' || replayViewTab !== 'compare' || !currentFrame) return;
    const targetPath = activeReplayFile?.path ?? currentFrame.event.target_path;
    if (!targetPath) {
      setCompareData(null);
      return;
    }

    let cancelled = false;
    setCompareLoading(true);
    apiRequest<ReplayCompareResponse>(
      `/api/projects/${projectId}/history/compare?branchId=${encodeURIComponent(branchId)}&path=${encodeURIComponent(
        targetPath
      )}&fromEventId=${encodeURIComponent(currentFrame.event.id)}&toEventId=current`
    )
      .then((res) => {
        if (!cancelled) setCompareData(res);
      })
      .catch(() => {
        if (!cancelled) setCompareData(null);
      })
      .finally(() => {
        if (!cancelled) setCompareLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, replayViewTab, currentFrame?.event.id, activeReplayFile?.path, projectId, branchId]);

  const eventLinkedNotes = useMemo(() => {
    if (!currentFrame) return [];
    return replayNotes.filter((n) => n.event_id === currentFrame.event.id);
  }, [replayNotes, currentFrame]);

  const timelineContextNotes = useMemo(() => {
    if (!currentFrame) return [];
    const evTime = new Date(currentFrame.event.created_at).getTime();
    return replayNotes.filter(
      (n) =>
        n.event_id !== currentFrame.event.id &&
        new Date(n.created_at).getTime() <= evTime &&
        (!currentFrame.event.target_path || !n.file_path || n.file_path === currentFrame.event.target_path)
    );
  }, [replayNotes, currentFrame]);

  const jumpToSnapshot = (snapId: string) => {
    const snap = snapshots.find((s) => s.id === snapId);
    if (!snap || frames.length === 0) return;
    const snapMs = new Date(snap.created_at).getTime();
    let bestIdx = 0;
    for (let i = 0; i < frames.length; i++) {
      if (new Date(frames[i].event.created_at).getTime() <= snapMs) {
        bestIdx = i;
      }
    }
    setPlaying(false);
    setStepIdx(bestIdx);
  };

  const openRestorePreview = async () => {
    if (!currentFrame) return;
    setRestoreFeedback(null);
    const preview = await apiRequest<RestorePreviewResponse>(
      `/api/projects/${projectId}/replay/preview-restore?branchId=${encodeURIComponent(
        branchId
      )}&eventId=${encodeURIComponent(currentFrame.event.id)}`
    );
    setRestorePreview(preview);
  };

  const confirmRestore = async () => {
    if (!restorePreview) return;
    setRestoreBusy(true);
    try {
      await apiRequest(`/api/projects/${projectId}/replay/restore`, {
        method: 'POST',
        body: JSON.stringify({
          branchId: restorePreview.branchId,
          eventId: restorePreview.targetType === 'event' ? restorePreview.targetId : undefined,
          snapshotId: restorePreview.targetType === 'snapshot' ? restorePreview.targetId : undefined,
        }),
      });
      setRestorePreview(null);
      setRestoreFeedback('Workspace restored cleanly. Previous state and all subsequent history remain preserved.');
      await loadReplay();
      if (frames.length > 0) {
        setStepIdx(frames.length); // jump to the newly recorded restoration step
      }
      onRestored?.();
    } catch (err) {
      setRestoreFeedback(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setRestoreBusy(false);
    }
  };

  const handleAttachNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentFrame || !noteTitle.trim() || !noteContent.trim()) return;
    setNoteBusy(true);
    try {
      await apiRequest(`/api/projects/${projectId}/notes`, {
        method: 'POST',
        body: JSON.stringify({
          title: noteTitle.trim(),
          content: noteContent.trim(),
          category: noteCategory,
          filePath: activeReplayFile?.path || currentFrame.event.target_path || null,
          eventId: currentFrame.event.id,
        }),
      });
      setNoteTitle('');
      setNoteContent('');
      setShowNoteForm(false);
      await loadReplay(currentFrame.event.id);
    } finally {
      setNoteBusy(false);
    }
  };

  return (
    <div className="h-full flex flex-col bg-white dark:bg-[#0F141F]">
      <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <History className="w-4 h-4 text-sky-500" />
          <h2 className="font-display text-sm font-semibold">Activity History & Project Replay</h2>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg text-xs">
          <button
            type="button"
            onClick={() => {
              setPlaying(false);
              setMode('timeline');
            }}
            className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap ${
              mode === 'timeline' ? 'bg-white dark:bg-slate-800 shadow-sm' : 'text-slate-500'
            }`}
          >
            Activity Timeline
          </button>
          <button
            type="button"
            onClick={() => setMode('replay')}
            className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap ${
              mode === 'replay' ? 'bg-white dark:bg-slate-800 shadow-sm' : 'text-slate-500'
            }`}
          >
            Project Replay
          </button>
        </div>
      </div>

      {restoreFeedback && (
        <div className="px-5 py-2 bg-emerald-500/10 border-b border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
          <span>{restoreFeedback}</span>
          <button type="button" onClick={() => setRestoreFeedback(null)} className="text-slate-400 hover:text-slate-700">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {mode === 'timeline' ? (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 text-xs">
            <Filter className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={actorFilter}
              onChange={(e) => setActorFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
            >
              <option value="">All Contributors</option>
              {members.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.display_name}
                </option>
              ))}
            </select>
            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
            >
              <option value="">All Actions</option>
              <option value="file_create">File Created</option>
              <option value="file_edit">Code Edited</option>
              <option value="file_rename">Renamed</option>
              <option value="file_move">Moved</option>
              <option value="file_delete">Deleted</option>
              <option value="file_recover">Recovered</option>
              <option value="snapshot_create">Snapshot Created</option>
              <option value="snapshot_restore">Restored</option>
              <option value="branch_create">Branch Created</option>
              <option value="branch_merge">Branch Merged</option>
              <option value="note_create">Note Recorded</option>
              <option value="review_create">Review Proposed</option>
              <option value="review_decision">Review Decision</option>
              <option value="member_invite">Member Invited</option>
              <option value="role_change">Permission Change</option>
            </select>
            <input
              type="text"
              value={fileFilter}
              onChange={(e) => setFileFilter(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadTimeline(1)}
              placeholder="Filter by file path..."
              className="px-2.5 py-1.5 rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono"
            />
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="px-2 py-1.5 rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
            />
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="px-2 py-1.5 rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
            />
            <button
              type="button"
              onClick={() => loadTimeline(1)}
              className="px-3 py-1.5 rounded-md bg-sky-600 text-white font-medium"
            >
              Apply
            </button>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 px-5">
            {events.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">No recorded activity matches your filters.</p>
            ) : (
              events.map((ev) => (
                <div key={ev.id} className="py-3 space-y-2">
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-0.5 min-w-0">
                      <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                        {ev.summary}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums flex flex-wrap items-center gap-2">
                        <span className="font-medium text-slate-700 dark:text-slate-300">{ev.actor_name}</span>
                        <span>·</span>
                        <span>{ev.action_type.replace(/_/g, ' ')}</span>
                        {ev.branch_name && (
                          <>
                            <span>·</span>
                            <span className="font-mono">{ev.branch_name}</span>
                          </>
                        )}
                        {ev.target_path && (
                          <>
                            <span>·</span>
                            <span className="font-mono text-sky-600 dark:text-sky-400">{ev.target_path}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 text-xs text-slate-400 tabular-nums">
                      <span title={ev.created_at}>{formatRelativeTime(ev.created_at)}</span>
                      <button
                        type="button"
                        onClick={async () => {
                          setMode('replay');
                          await loadReplay(ev.id);
                        }}
                        className="text-slate-500 hover:text-sky-500 inline-flex items-center gap-1"
                        title="Open in Project Replay"
                      >
                        <Eye className="w-3 h-3" />
                        <span>Replay</span>
                      </button>
                      {(ev.previous_state !== null || ev.new_state !== null || ev.commit_message) && (
                        <button
                          type="button"
                          onClick={() => setExpandedId(expandedId === ev.id ? null : ev.id)}
                          className="text-sky-600 dark:text-sky-400 hover:underline"
                        >
                          {expandedId === ev.id ? 'Hide' : 'Inspect'}
                        </button>
                      )}
                    </div>
                  </div>

                  {expandedId === ev.id && (
                    <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                      <div className="text-slate-500 tabular-nums">
                        Timestamp: {new Date(ev.created_at).toLocaleString()}
                      </div>
                      {ev.commit_message && (
                        <div className="p-2 rounded bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
                          {renderColorCodedPatch(ev.commit_message)}
                        </div>
                      )}
                      {ev.previous_state !== null && ev.new_state !== null && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div>
                            <div className="text-slate-500 mb-1">Previous State</div>
                            <pre className="p-2 rounded bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 font-mono max-h-40 overflow-auto">
                              {ev.previous_state}
                            </pre>
                          </div>
                          <div>
                            <div className="text-slate-500 mb-1">New State</div>
                            <pre className="p-2 rounded bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 font-mono max-h-40 overflow-auto">
                              {ev.new_state}
                            </pre>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="px-5 py-2.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 tabular-nums">
            <span>{pagination.total} recorded events</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => loadTimeline(pagination.page - 1)}
                className="px-2 py-1 rounded border border-slate-200 dark:border-slate-800 disabled:opacity-40 inline-flex items-center gap-1"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <span>
                Page {pagination.page} / {pagination.totalPages}
              </span>
              <button
                type="button"
                disabled={!pagination.hasMore}
                onClick={() => loadTimeline(pagination.page + 1)}
                className="px-2 py-1 rounded border border-slate-200 dark:border-slate-800 disabled:opacity-40 inline-flex items-center gap-1"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {frames.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No recorded development history on this branch yet.
            </div>
          ) : (
            <>
              <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPlaying(false);
                        setStepIdx((i) => Math.max(0, i - 1));
                      }}
                      disabled={stepIdx === 0}
                      className="p-1.5 rounded-md border border-slate-200 dark:border-slate-800 disabled:opacity-40"
                      title="Previous step"
                    >
                      <SkipBack className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (stepIdx >= frames.length - 1) setStepIdx(0);
                        setPlaying((p) => !p);
                      }}
                      className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      <span>{playing ? 'Pause' : 'Play History'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPlaying(false);
                        setStepIdx((i) => Math.min(frames.length - 1, i + 1));
                      }}
                      disabled={stepIdx >= frames.length - 1}
                      className="p-1.5 rounded-md border border-slate-200 dark:border-slate-800 disabled:opacity-40"
                      title="Next step"
                    >
                      <SkipForward className="w-3.5 h-3.5" />
                    </button>

                    <select
                      value={stepIdx}
                      onChange={(e) => {
                        setPlaying(false);
                        setStepIdx(Number(e.target.value));
                      }}
                      className="px-2 py-1.5 rounded-md bg-white dark:bg-[#0F141F] border border-slate-200 dark:border-slate-800 text-xs font-mono max-w-[240px]"
                      title="Jump to event"
                    >
                      {frames.map((f, idx) => (
                        <option key={f.event.id} value={idx}>
                          #{f.step} · {f.event.actor_name}: {f.event.summary.slice(0, 42)}
                        </option>
                      ))}
                    </select>

                    {snapshots.length > 0 && (
                      <div className="inline-flex items-center gap-1">
                        <Camera className="w-3.5 h-3.5 text-slate-400" />
                        <select
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) jumpToSnapshot(e.target.value);
                          }}
                          className="px-2 py-1.5 rounded-md bg-white dark:bg-[#0F141F] border border-slate-200 dark:border-slate-800 text-xs max-w-[180px]"
                          title="Jump to snapshot"
                        >
                          <option value="">Jump to snapshot...</option>
                          {snapshots.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({formatRelativeTime(s.created_at)})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    {currentFrame && (
                      <div className="flex items-center gap-1.5 text-xs text-slate-500 tabular-nums">
                        <Clock className="w-3.5 h-3.5" />
                        <span>{new Date(currentFrame.event.created_at).toLocaleString()}</span>
                      </div>
                    )}
                    {canEdit && currentFrame && (
                      <button
                        type="button"
                        onClick={openRestorePreview}
                        className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Preview Restore</span>
                      </button>
                    )}
                  </div>
                </div>

                <input
                  type="range"
                  min={0}
                  max={frames.length - 1}
                  value={stepIdx}
                  onChange={(e) => {
                    setPlaying(false);
                    setStepIdx(Number(e.target.value));
                  }}
                  className="w-full accent-sky-500"
                />

                {currentFrame && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: currentFrame.event.actor_color }}
                      />
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {currentFrame.event.actor_name}
                      </span>
                      <span className="text-slate-600 dark:text-slate-300 truncate">
                        — {currentFrame.event.summary}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 dark:bg-slate-800 rounded-md shrink-0">
                      <button
                        type="button"
                        onClick={() => setReplayViewTab('diff')}
                        className={`px-2.5 py-1 rounded whitespace-nowrap ${
                          replayViewTab === 'diff' ? 'bg-white dark:bg-slate-700 font-medium' : 'text-slate-500'
                        }`}
                      >
                        Step Diff
                      </button>
                      <button
                        type="button"
                        onClick={() => setReplayViewTab('editor')}
                        className={`px-2.5 py-1 rounded whitespace-nowrap ${
                          replayViewTab === 'editor' ? 'bg-white dark:bg-slate-700 font-medium' : 'text-slate-500'
                        }`}
                      >
                        Read-Only Editor
                      </button>
                      <button
                        type="button"
                        onClick={() => setReplayViewTab('compare')}
                        className={`px-2.5 py-1 rounded inline-flex items-center gap-1 whitespace-nowrap ${
                          replayViewTab === 'compare' ? 'bg-white dark:bg-slate-700 font-medium' : 'text-slate-500'
                        }`}
                      >
                        <GitCompare className="w-3 h-3" />
                        <span>Compare with Current</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {currentFrame && (
                <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0">
                  {/* Left Sidebar: Files at Step */}
                  <div className="lg:col-span-3 border-r border-slate-200 dark:border-slate-800 overflow-y-auto p-3 space-y-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-500 mb-1.5">
                        Project Tree at Step #{currentFrame.step} ({currentFrame.filesAtStep.length})
                      </div>
                      <div className="space-y-0.5">
                        {currentFrame.filesAtStep.map((f) => (
                          <button
                            key={f.path}
                            type="button"
                            onClick={() => {
                              setSelectedReplayFile(f.path);
                              if (replayViewTab === 'diff') setReplayViewTab('editor');
                            }}
                            className={`w-full text-left px-2 py-1 rounded text-xs font-mono truncate flex items-center gap-1.5 ${
                              activeReplayFile?.path === f.path
                                ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                                : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            <FileText className="w-3 h-3 shrink-0" />
                            <span className="truncate">{f.path}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Center Pane: Diff / Read-Only Historical Editor / Compare */}
                  <div className="lg:col-span-6 flex flex-col min-h-0 bg-white dark:bg-[#0B0F17] border-r border-slate-200 dark:border-slate-800">
                    {replayViewTab === 'diff' ? (
                      <div className="flex-1 overflow-auto p-4 space-y-3">
                        {currentFrame.patch ? (
                          <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                            <div className="px-3 py-2 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-xs font-mono flex items-center justify-between">
                              <span>{currentFrame.event.target_path}</span>
                              <span className="text-slate-500">{currentFrame.event.action_type.replace(/_/g, ' ')}</span>
                            </div>
                            <div className="p-3">{renderColorCodedPatch(currentFrame.patch)}</div>
                          </div>
                        ) : (
                          <div className="text-xs text-slate-500 space-y-2 p-2">
                            <p className="font-medium text-slate-800 dark:text-slate-200">
                              {currentFrame.event.summary}
                            </p>
                            {currentFrame.event.commit_message && <p>{currentFrame.event.commit_message}</p>}
                          </div>
                        )}
                      </div>
                    ) : replayViewTab === 'editor' ? (
                      activeReplayFile ? (
                        <div className="flex-1 flex flex-col min-h-0">
                          <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-500/30 flex items-center justify-between text-xs">
                            <span className="font-mono font-medium text-amber-800 dark:text-amber-200 truncate">
                              Read-Only Historical Version · {activeReplayFile.path}
                            </span>
                            <span className="text-amber-700 dark:text-amber-300 tabular-nums shrink-0">
                              Step #{currentFrame.step}
                            </span>
                          </div>
                          <CodeEditor
                            fileId={`replay-${activeReplayFile.path}`}
                            language={activeReplayFile.language ?? 'plaintext'}
                            value={activeReplayFile.content}
                            theme={theme}
                            readOnly={true}
                            remotePresence={[]}
                            onChange={() => {}}
                            onCursorChange={() => {}}
                            onDiagnosticsChange={() => {}}
                          />
                        </div>
                      ) : (
                        <div className="p-6 text-xs text-slate-500">
                          {currentFrame.event.action_type === 'file_delete'
                            ? `${currentFrame.event.target_path} was deleted at this step.`
                            : 'Select a file from the step tree to inspect its historical contents.'}
                        </div>
                      )
                    ) : (
                      <div className="flex-1 overflow-auto p-4 space-y-3">
                        {compareLoading ? (
                          <p className="text-xs text-slate-500">Computing historical comparison...</p>
                        ) : compareData ? (
                          <div className="space-y-3">
                            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="space-y-0.5">
                                <div className="font-mono font-medium text-slate-900 dark:text-white">
                                  {compareData.path}
                                </div>
                                <div className="text-slate-500">
                                  {compareData.fromLabel} → {compareData.toLabel}
                                </div>
                              </div>
                              <div className="font-mono tabular-nums flex items-center gap-3">
                                <span className="text-emerald-500">+{compareData.addedLines}</span>
                                <span className="text-rose-500">-{compareData.removedLines}</span>
                                {!compareData.toExists && (
                                  <span className="text-amber-500">Deleted in current</span>
                                )}
                              </div>
                            </div>
                            {compareData.fromContent === compareData.toContent &&
                            compareData.fromExists === compareData.toExists ? (
                              <p className="text-xs text-slate-500">
                                This historical version is identical to the current live file.
                              </p>
                            ) : (
                              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                                {renderColorCodedPatch(compareData.patch)}
                              </div>
                            )}
                          </div>
                        ) : (
                          <p className="text-xs text-slate-500">
                            Select a file event to compare against the current live file.
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Right Pane: Contributor Details & Chronological Notes */}
                  <div className="lg:col-span-3 overflow-y-auto p-4 space-y-4">
                    <div className="space-y-2 pb-3 border-b border-slate-200 dark:border-slate-800 text-xs">
                      <div className="font-semibold text-slate-500">Contributor & Event</div>
                      <div className="flex items-center gap-2">
                        <span
                          className="w-7 h-7 rounded-full text-white font-semibold flex items-center justify-center shrink-0"
                          style={{ backgroundColor: currentFrame.event.actor_color }}
                        >
                          {currentFrame.event.actor_name.slice(0, 1).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 dark:text-white truncate">
                            {currentFrame.event.actor_name}
                          </div>
                          <div className="text-slate-500 truncate">@{currentFrame.event.actor_username}</div>
                        </div>
                      </div>
                      <div className="text-slate-600 dark:text-slate-300">{currentFrame.event.summary}</div>
                      {currentFrame.event.target_path && (
                        <div className="font-mono text-sky-600 dark:text-sky-400 break-all">
                          {currentFrame.event.target_path}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-500">Recorded Notes for This Change</span>
                        <button
                          type="button"
                          onClick={() => setShowNoteForm((v) => !v)}
                          className="text-sky-600 dark:text-sky-400 hover:underline inline-flex items-center gap-1"
                        >
                          <MessageSquarePlus className="w-3.5 h-3.5" />
                          <span>Add Note</span>
                        </button>
                      </div>

                      {showNoteForm && (
                        <form
                          onSubmit={handleAttachNote}
                          className="p-2.5 rounded-lg bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 space-y-2"
                        >
                          <select
                            value={noteCategory}
                            onChange={(e) => setNoteCategory(e.target.value)}
                            className="w-full px-2 py-1 rounded bg-white dark:bg-[#0F141F] border border-slate-200 dark:border-slate-800 text-xs"
                          >
                            <option value="architecture">Architecture Decision</option>
                            <option value="bug">Bug / Regression Note</option>
                            <option value="discovery">Discovery</option>
                            <option value="docs">Documentation</option>
                            <option value="general">General</option>
                          </select>
                          <input
                            type="text"
                            required
                            value={noteTitle}
                            onChange={(e) => setNoteTitle(e.target.value)}
                            placeholder="Short explanation title..."
                            className="w-full px-2 py-1 rounded bg-white dark:bg-[#0F141F] border border-slate-200 dark:border-slate-800 text-xs"
                          />
                          <textarea
                            rows={3}
                            required
                            value={noteContent}
                            onChange={(e) => setNoteContent(e.target.value)}
                            placeholder="Document why this change was made..."
                            className="w-full px-2 py-1 rounded bg-white dark:bg-[#0F141F] border border-slate-200 dark:border-slate-800 text-xs"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setShowNoteForm(false)}
                              className="px-2 py-1 text-slate-500"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={noteBusy}
                              className="px-2.5 py-1 rounded bg-sky-600 text-white font-medium"
                            >
                              Save Note
                            </button>
                          </div>
                        </form>
                      )}

                      {eventLinkedNotes.length === 0 ? (
                        <p className="text-slate-500 italic">No note recorded for this change.</p>
                      ) : (
                        eventLinkedNotes.map((n) => (
                          <div
                            key={n.id}
                            className="p-2.5 rounded-lg bg-sky-500/8 border border-sky-500/25 space-y-1"
                          >
                            <div className="font-medium text-slate-900 dark:text-white">{n.title}</div>
                            <p className="text-slate-600 dark:text-slate-300 whitespace-pre-wrap">{n.content}</p>
                            <div className="text-[11px] text-slate-500">
                              {n.category} · {n.author_name} · {formatRelativeTime(n.created_at)}
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    {timelineContextNotes.length > 0 && (
                      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                        <div className="font-semibold text-slate-500">
                          Earlier Notes Recorded By This Time
                        </div>
                        {timelineContextNotes.slice(-4).map((n) => (
                          <div
                            key={n.id}
                            className="p-2 rounded bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 space-y-0.5"
                          >
                            <div className="font-medium truncate">{n.title}</div>
                            <div className="text-slate-500">
                              {n.category} · {n.author_name}
                              {n.file_path ? ` · ${n.file_path}` : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {restorePreview && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-xl max-w-3xl w-full max-h-[85vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="space-y-0.5">
                <h3 className="font-display text-sm font-semibold">
                  Preview Restoration — {restorePreview.targetLabel}
                </h3>
                <p className="text-xs text-slate-500">
                  Branch: {restorePreview.branchName} · Target timestamp:{' '}
                  {new Date(restorePreview.targetTimestamp).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRestorePreview(null)}
                className="text-slate-400 hover:text-slate-800 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 text-xs">
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200">
                An automatic pre-restore safety snapshot will be created first. Existing history and subsequent
                activity events will never be deleted; this restoration will appear as a new timeline event.
              </div>

              <div className="flex flex-wrap items-center gap-4 tabular-nums font-medium">
                <span className="text-emerald-600 dark:text-emerald-400">
                  +{restorePreview.summary.added} added
                </span>
                <span className="text-sky-600 dark:text-sky-400">
                  {restorePreview.summary.modified} modified
                </span>
                <span className="text-rose-600 dark:text-rose-400">
                  -{restorePreview.summary.deleted} deleted
                </span>
                <span className="text-slate-500">
                  {restorePreview.summary.unchanged} unchanged
                </span>
              </div>

              {restorePreview.changes.length === 0 ? (
                <p className="text-slate-500">
                  The current workspace already matches this historical state with zero file differences.
                </p>
              ) : (
                <div className="space-y-3">
                  {restorePreview.changes.map((c) => (
                    <div
                      key={c.path}
                      className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
                    >
                      <div className="px-3 py-2 bg-slate-50 dark:bg-slate-900 flex items-center justify-between">
                        <span className="font-mono font-medium">{c.path}</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {c.status} (+{c.addedLines} / -{c.removedLines})
                        </span>
                      </div>
                      <div className="p-3 max-h-48 overflow-auto bg-white dark:bg-[#0B0F17]">
                        {renderColorCodedPatch(c.patch)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setRestorePreview(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoreBusy}
                onClick={confirmRestore}
                className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{restoreBusy ? 'Restoring...' : 'Confirm Restore'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
