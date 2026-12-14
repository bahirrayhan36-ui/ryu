import React, { useMemo, useRef, useState } from 'react';
import {
  FileCode2,
  Folder,
  FolderOpen,
  FilePlus2,
  FolderPlus,
  Upload,
  Pencil,
  Trash2,
  RotateCcw,
  ChevronRight,
  ChevronDown,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type { FileItem, OnlinePresence } from '../../types';

interface ExplorerPanelProps {
  projectId: string;
  branchId: string;
  files: FileItem[];
  deletedFiles: FileItem[];
  activeFileId: string | null;
  canEdit: boolean;
  remotePresence: OnlinePresence[];
  onOpenFile: (fileId: string) => void;
  onRefreshFiles: () => Promise<void>;
}

interface TreeNode {
  name: string;
  path: string;
  file?: FileItem;
  children: TreeNode[];
}

function buildTree(items: FileItem[]): TreeNode[] {
  const root: TreeNode[] = [];
  const nodeMap = new Map<string, TreeNode>();

  const sorted = [...items].sort((a, b) => {
    if (a.is_folder !== b.is_folder) return b.is_folder - a.is_folder;
    return a.path.localeCompare(b.path);
  });

  for (const item of sorted) {
    const parts = item.path.split('/');
    let currentList = root;
    let currentPath = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      let existing = nodeMap.get(currentPath);
      if (!existing) {
        existing = {
          name: part,
          path: currentPath,
          file: i === parts.length - 1 ? item : undefined,
          children: [],
        };
        nodeMap.set(currentPath, existing);
        currentList.push(existing);
      } else if (i === parts.length - 1) {
        existing.file = item;
      }
      currentList = existing.children;
    }
  }

  return root;
}

export const ExplorerPanel: React.FC<ExplorerPanelProps> = ({
  projectId,
  branchId,
  files,
  deletedFiles,
  activeFileId,
  canEdit,
  remotePresence,
  onOpenFile,
  onRefreshFiles,
}) => {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ src: true, pipelines: true });
  const [creatingKind, setCreatingKind] = useState<'file' | 'folder' | null>(null);
  const [newPath, setNewPath] = useState('');
  const [renamingFile, setRenamingFile] = useState<FileItem | null>(null);
  const [renameTarget, setRenameTarget] = useState('');
  const [showTrash, setShowTrash] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const tree = useMemo(() => buildTree(files), [files]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPath.trim() || !creatingKind) return;
    setError(null);
    try {
      const res = await apiRequest<{ files: FileItem[] }>(
        `/api/projects/${projectId}/branches/${branchId}/files`,
        {
          method: 'POST',
          body: JSON.stringify({
            path: newPath.trim(),
            isFolder: creatingKind === 'folder',
            content: '',
          }),
        }
      );
      setCreatingKind(null);
      setNewPath('');
      await onRefreshFiles();
      const created = res.files[0];
      if (created && !created.is_folder) {
        onOpenFile(created.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create.');
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    setError(null);
    try {
      const payload: Array<{ path: string; content: string }> = [];
      for (const f of Array.from(fileList)) {
        if (f.size > 1_500_000) {
          throw new Error(`File "${f.name}" exceeds 1.5 MB text upload limit.`);
        }
        const text = await f.text();
        const relPath = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
        payload.push({ path: relPath, content: text });
      }
      await apiRequest(`/api/projects/${projectId}/branches/${branchId}/files`, {
        method: 'POST',
        body: JSON.stringify({ files: payload }),
      });
      await onRefreshFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      e.target.value = '';
    }
  };

  const handleRenameMove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingFile || !renameTarget.trim()) return;
    setError(null);
    try {
      await apiRequest(
        `/api/projects/${projectId}/branches/${branchId}/files/${renamingFile.id}/move`,
        {
          method: 'PATCH',
          body: JSON.stringify({ newPath: renameTarget.trim() }),
        }
      );
      setRenamingFile(null);
      setRenameTarget('');
      await onRefreshFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Move/rename failed.');
    }
  };

  const handleDelete = async (file: FileItem) => {
    setError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/branches/${branchId}/files/${file.id}`, {
        method: 'DELETE',
      });
      await onRefreshFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleRecover = async (fileId: string) => {
    setError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/branches/${branchId}/files/${fileId}/recover`, {
        method: 'POST',
      });
      await onRefreshFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recovery failed.');
    }
  };

  const renderNodes = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => {
      const isFolder = node.file ? Boolean(node.file.is_folder) : node.children.length > 0;
      const isOpen = expanded[node.path] ?? true;
      const isActive = node.file && node.file.id === activeFileId;
      const viewers = node.file ? remotePresence.filter((p) => p.activeFileId === node.file!.id) : [];

      return (
        <div key={node.path}>
          <div
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
            className={`group pr-2 py-1 flex items-center justify-between gap-1 text-xs rounded-md cursor-pointer transition-colors ${
              isActive
                ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400 font-medium'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
            }`}
            onClick={() => {
              if (isFolder) {
                setExpanded((prev) => ({ ...prev, [node.path]: !isOpen }));
              } else if (node.file) {
                onOpenFile(node.file.id);
              }
            }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {isFolder ? (
                <>
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                  {isOpen ? (
                    <FolderOpen className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  ) : (
                    <Folder className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-3.5 shrink-0" />
                  <FileCode2 className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                </>
              )}
              <span className="truncate font-mono">{node.name}</span>
              {viewers.length > 0 && (
                <span className="flex items-center gap-0.5 shrink-0" title={viewers.map((v) => v.user.displayName).join(', ')}>
                  {viewers.slice(0, 3).map((v) => (
                    <span
                      key={v.clientId}
                      className="w-2 h-2 rounded-full inline-block"
                      style={{ backgroundColor: v.user.avatarColor }}
                    />
                  ))}
                </span>
              )}
            </div>

            {canEdit && node.file && (
              <div
                className="hidden group-hover:flex items-center gap-1 shrink-0"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => {
                    setRenamingFile(node.file!);
                    setRenameTarget(node.file!.path);
                  }}
                  title="Rename or move"
                  className="p-0.5 text-slate-400 hover:text-slate-900 dark:hover:text-white"
                >
                  <Pencil className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(node.file!)}
                  title="Delete (recoverable)"
                  className="p-0.5 text-slate-400 hover:text-rose-500"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>

          {isFolder && isOpen && node.children.length > 0 && renderNodes(node.children, depth + 1)}
        </div>
      );
    });

  return (
    <div className="h-full flex flex-col">
      <div className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">Project Explorer</span>
        {canEdit && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setCreatingKind('file');
                setNewPath('');
              }}
              title="New file"
              className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setCreatingKind('folder');
                setNewPath('');
              }}
              title="New folder"
              className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => uploadInputRef.current?.click()}
              title="Upload files"
              className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <Upload className="w-3.5 h-3.5" />
            </button>
            <input
              ref={uploadInputRef}
              type="file"
              multiple
              onChange={handleUpload}
              className="hidden"
            />
          </div>
        )}
      </div>

      {error && (
        <div className="mx-2 mt-2 p-2 rounded bg-red-50 dark:bg-red-950/40 text-xs text-red-600 dark:text-red-300">
          {error}
        </div>
      )}

      {creatingKind && (
        <form onSubmit={handleCreate} className="p-2 border-b border-slate-200 dark:border-slate-800 space-y-2">
          <input
            type="text"
            autoFocus
            value={newPath}
            onChange={(e) => setNewPath(e.target.value)}
            placeholder={creatingKind === 'folder' ? 'src/utils' : 'src/helper.js'}
            className="w-full px-2.5 py-1.5 text-xs rounded bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setCreatingKind(null)}
              className="px-2 py-1 text-xs text-slate-500"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-2.5 py-1 text-xs rounded bg-sky-600 text-white font-medium"
            >
              Create
            </button>
          </div>
        </form>
      )}

      {renamingFile && (
        <form onSubmit={handleRenameMove} className="p-2 border-b border-slate-200 dark:border-slate-800 space-y-2">
          <div className="text-xs text-slate-500">Rename / Move path:</div>
          <input
            type="text"
            autoFocus
            value={renameTarget}
            onChange={(e) => setRenameTarget(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs rounded bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setRenamingFile(null)}
              className="px-2 py-1 text-xs text-slate-500"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-2.5 py-1 text-xs rounded bg-sky-600 text-white font-medium"
            >
              Move
            </button>
          </div>
        </form>
      )}

      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
        {tree.length === 0 ? (
          <div className="p-4 text-xs text-slate-500 text-center">
            No files on this branch yet.
          </div>
        ) : (
          renderNodes(tree, 0)
        )}
      </div>

      <div className="border-t border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setShowTrash((v) => !v)}
          className="w-full px-3 py-2 text-xs flex items-center justify-between text-slate-500 hover:text-slate-900 dark:hover:text-white"
        >
          <span className="flex items-center gap-1.5">
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Deleted File Recovery ({deletedFiles.length})</span>
          </span>
          {showTrash ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </button>
        {showTrash && (
          <div className="max-h-40 overflow-y-auto px-2 pb-2 space-y-1">
            {deletedFiles.length === 0 ? (
              <p className="text-xs text-slate-400 px-1 py-1">No deleted files on this branch.</p>
            ) : (
              deletedFiles.map((df) => (
                <div
                  key={df.id}
                  className="px-2 py-1 rounded bg-slate-50 dark:bg-[#0B0F17] flex items-center justify-between gap-2 text-xs"
                >
                  <span className="truncate font-mono text-slate-500">{df.path}</span>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => handleRecover(df.id)}
                      className="text-sky-600 dark:text-sky-400 hover:underline shrink-0"
                    >
                      Restore
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
