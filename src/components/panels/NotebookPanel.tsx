import React, { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BookOpen, Plus, Trash2, Paperclip } from 'lucide-react';
import { apiRequest, formatRelativeTime } from '../../lib/api';
import type { FileItem, NoteItem, ProjectRole, User } from '../../types';

interface NotebookPanelProps {
  projectId: string;
  user: User;
  myRole: ProjectRole;
  files: FileItem[];
  activeFilePath: string | null;
  activeCursorLine: number | null;
}

const CATEGORIES = [
  { value: 'all', label: 'All Notes' },
  { value: 'general', label: 'General' },
  { value: 'architecture', label: 'Architecture' },
  { value: 'docs', label: 'Technical Docs' },
  { value: 'instructions', label: 'Dev Instructions' },
  { value: 'bug', label: 'Bug Reports' },
  { value: 'todo', label: 'TODO Lists' },
  { value: 'meeting', label: 'Meeting Notes' },
  { value: 'discovery', label: 'Discoveries' },
];

export const NotebookPanel: React.FC<NotebookPanelProps> = ({
  projectId,
  user,
  myRole,
  files,
  activeFilePath,
  activeCursorLine,
}) => {
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [showNew, setShowNew] = useState(false);

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('architecture');
  const [content, setContent] = useState('');
  const [attachFile, setAttachFile] = useState(activeFilePath ?? '');
  const [attachLine, setAttachLine] = useState(activeCursorLine ? String(activeCursorLine) : '');
  const [error, setError] = useState<string | null>(null);

  const canAddNote = myRole !== 'viewer';

  const loadNotes = async () => {
    const res = await apiRequest<{ notes: NoteItem[] }>(`/api/projects/${projectId}/notes`);
    setNotes(res.notes);
  };

  useEffect(() => {
    loadNotes();
  }, [projectId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/notes`, {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          category,
          content,
          filePath: attachFile.trim() || null,
          lineNumber: attachLine ? Number(attachLine) : null,
        }),
      });
      setTitle('');
      setContent('');
      setShowNew(false);
      await loadNotes();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save note.');
    }
  };

  const handleDelete = async (noteId: string) => {
    await apiRequest(`/api/projects/${projectId}/notes/${noteId}`, { method: 'DELETE' });
    await loadNotes();
  };

  const visibleNotes =
    categoryFilter === 'all' ? notes : notes.filter((n) => n.category === categoryFilter);

  return (
    <div className="h-full flex flex-col bg-white dark:bg-[#0F141F]">
      <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-sky-500" />
          <h2 className="font-display text-sm font-semibold">Project Notebook & Documentation</h2>
        </div>
        {canAddNote && (
          <button
            type="button"
            onClick={() => {
              setAttachFile(activeFilePath ?? '');
              setAttachLine(activeCursorLine ? String(activeCursorLine) : '');
              setShowNew((v) => !v);
            }}
            className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showNew ? 'Close Editor' : 'Add Note'}</span>
          </button>
        )}
      </div>

      <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto">
        {CATEGORIES.map((c) => (
          <button
            key={c.value}
            type="button"
            onClick={() => setCategoryFilter(c.value)}
            className={`px-2.5 py-1 rounded-md text-xs whitespace-nowrap shrink-0 transition-colors ${
              categoryFilter === c.value
                ? 'bg-sky-600 text-white font-medium'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {error && (
          <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 text-xs text-red-600 dark:text-red-300">
            {error}
          </div>
        )}

        {showNew && (
          <form
            onSubmit={handleCreate}
            className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] space-y-3"
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Document / note title..."
                className="md:col-span-2 px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800"
              />
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800"
              >
                {CATEGORIES.filter((c) => c.value !== 'all').map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <select
                value={attachFile}
                onChange={(e) => setAttachFile(e.target.value)}
                className="md:col-span-2 px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 font-mono"
              >
                <option value="">Attach to specific file (optional)</option>
                {files
                  .filter((f) => !f.is_folder)
                  .map((f) => (
                    <option key={f.id} value={f.path}>
                      {f.path}
                    </option>
                  ))}
              </select>
              <input
                type="number"
                min={1}
                value={attachLine}
                onChange={(e) => setAttachLine(e.target.value)}
                placeholder="Line # (optional)"
                className="px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 font-mono"
              />
            </div>

            <textarea
              rows={5}
              required
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Write Markdown notes, architecture decisions, checklists (- [ ] task), or code snippets..."
              className="w-full px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 font-mono"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNew(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
              >
                Save Note
              </button>
            </div>
          </form>
        )}

        {visibleNotes.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            No documentation or notes in this category yet.
          </div>
        ) : (
          <div className="space-y-4">
            {visibleNotes.map((note) => (
              <article
                key={note.id}
                className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17]/70 space-y-3"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <h3 className="font-display text-sm font-semibold">{note.title}</h3>
                    <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2 tabular-nums">
                      <span className="capitalize">{note.category}</span>
                      <span>·</span>
                      <span>{note.author_name}</span>
                      <span>·</span>
                      <span>{formatRelativeTime(note.created_at)}</span>
                      {note.file_path && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-sky-600 dark:text-sky-400 inline-flex items-center gap-1">
                            <Paperclip className="w-3 h-3" />
                            {note.file_path}
                            {note.line_number ? `:${note.line_number}` : ''}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  {(note.author_id === user.id || myRole === 'owner' || myRole === 'admin') && (
                    <button
                      type="button"
                      onClick={() => handleDelete(note.id)}
                      className="text-slate-400 hover:text-rose-500 p-1"
                      title="Delete note"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="prose prose-sm dark:prose-invert max-w-none text-xs leading-relaxed text-slate-700 dark:text-slate-300 space-y-2">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{note.content}</ReactMarkdown>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
