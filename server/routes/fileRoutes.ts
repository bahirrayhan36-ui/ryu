import express from 'express';
import { createTwoFilesPatch } from 'diff';
import { broadcastToProject } from '../collaboration.ts';
import { threeWayMerge } from '../mergeUtil.ts';
import {
  createSnapshotRecord,
  db,
  detectLanguage,
  newId,
  nowIso,
  recordActivity,
} from '../db.ts';
import {
  applyExternalContentToYDoc,
  flushFileCheckpoint,
  makeFileDocKey,
  syncMetaDocFileEvent,
} from '../yjsEngine.ts';
import { requireAuth, requireProjectRole, type AuthenticatedRequest } from '../permissions.ts';

const router = express.Router({ mergeParams: true });

export function sanitizeRepoPath(input: string): string | null {
  const normalized = input.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  if (!normalized || normalized.includes('\0')) return null;
  const segments = normalized.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) return null;
  return normalized;
}

function verifyBranch(projectId: string, branchId: string) {
  return db
    .prepare('SELECT * FROM branches WHERE id = ? AND project_id = ?')
    .get(branchId, projectId);
}

router.get('/', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const { branchId } = req.params;
  if (!verifyBranch(req.project!.id, branchId)) {
    res.status(404).json({ error: 'Branch not found' });
    return;
  }

  const includeDeleted = req.query.includeDeleted === '1';
  const rows = db
    .prepare(
      `SELECT f.*, u.display_name AS updated_by_name, u.avatar_color AS updated_by_color
       FROM files f
       JOIN users u ON u.id = f.updated_by
       WHERE f.project_id = ? AND f.branch_id = ? ${includeDeleted ? '' : 'AND f.is_deleted = 0'}
       ORDER BY f.is_folder DESC, f.path ASC`
    )
    .all(req.project!.id, branchId);

  res.json({ files: rows });
});

router.get('/search', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const { branchId } = req.params;
  const query = String(req.query.q ?? '').trim();
  if (!verifyBranch(req.project!.id, branchId)) {
    res.status(404).json({ error: 'Branch not found' });
    return;
  }
  if (!query) {
    res.json({ matches: [] });
    return;
  }

  const files = db
    .prepare(
      `SELECT id, path, name, content, language
       FROM files
       WHERE project_id = ? AND branch_id = ? AND is_deleted = 0 AND is_folder = 0`
    )
    .all(req.project!.id, branchId) as Array<{
    id: string;
    path: string;
    name: string;
    content: string;
    language: string;
  }>;

  const lowerQ = query.toLowerCase();
  const matches: Array<{ fileId: string; path: string; line: number; preview: string }> = [];

  for (const file of files) {
    const lines = file.content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(lowerQ)) {
        matches.push({
          fileId: file.id,
          path: file.path,
          line: i + 1,
          preview: lines[i].trim().slice(0, 140),
        });
        if (matches.length >= 200) break;
      }
    }
    if (matches.length >= 200) break;
  }

  res.json({ matches });
});

router.post('/', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const { branchId } = req.params;
  if (!verifyBranch(req.project!.id, branchId)) {
    res.status(404).json({ error: 'Branch not found' });
    return;
  }

  // Supports single file/folder OR batch upload `{ files: [{ path, content }] }`
  const batch = Array.isArray(req.body?.files)
    ? (req.body.files as Array<{ path?: string; content?: string; isFolder?: boolean }>)
    : [
        {
          path: String(req.body?.path ?? ''),
          content: String(req.body?.content ?? ''),
          isFolder: Boolean(req.body?.isFolder),
        },
      ];

  if (batch.length === 0 || batch.length > 200) {
    res.status(400).json({ error: 'Provide between 1 and 200 files.' });
    return;
  }

  const createdFiles: unknown[] = [];
  const ts = nowIso();

  try {
    const tx = db.transaction(() => {
      for (const item of batch) {
        const cleanPath = sanitizeRepoPath(String(item.path ?? ''));
        if (!cleanPath) {
          throw new Error(`Invalid file path: ${item.path}`);
        }
        const isFolder = Boolean(item.isFolder);
        const content = isFolder ? '' : String(item.content ?? '');

        // Ensure parent folders exist
        const parts = cleanPath.split('/');
        for (let i = 1; i < parts.length; i++) {
          const parentPath = parts.slice(0, i).join('/');
          const existingFolder = db
            .prepare(
              'SELECT id FROM files WHERE project_id = ? AND branch_id = ? AND path = ? AND is_deleted = 0'
            )
            .get(req.project!.id, branchId, parentPath);
          if (!existingFolder) {
            db.prepare(
              `INSERT INTO files (id, project_id, branch_id, path, name, is_folder, content, language, version, is_deleted, updated_by, updated_at, created_at)
               VALUES (?, ?, ?, ?, ?, 1, '', 'folder', 1, 0, ?, ?, ?)`
            ).run(newId(), req.project!.id, branchId, parentPath, parts[i - 1], req.user!.id, ts, ts);
          }
        }

        const dup = db
          .prepare(
            'SELECT id FROM files WHERE project_id = ? AND branch_id = ? AND path = ? AND is_deleted = 0'
          )
          .get(req.project!.id, branchId, cleanPath);

        if (dup) {
          throw new Error(`A file or folder already exists at "${cleanPath}".`);
        }

        const fileId = newId();
        const fileName = parts[parts.length - 1];
        const language = isFolder ? 'folder' : detectLanguage(cleanPath);

        db.prepare(
          `INSERT INTO files (id, project_id, branch_id, path, name, is_folder, content, language, version, is_deleted, updated_by, updated_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`
        ).run(
          fileId,
          req.project!.id,
          branchId,
          cleanPath,
          fileName,
          isFolder ? 1 : 0,
          content,
          language,
          req.user!.id,
          ts,
          ts
        );

        recordActivity({
          projectId: req.project!.id,
          branchId,
          actorId: req.user!.id,
          actionType: isFolder ? 'folder_create' : 'file_create',
          targetPath: cleanPath,
          summary: `${isFolder ? 'Created folder' : 'Created file'} ${cleanPath}`,
          newState: isFolder ? null : content,
          commitMessage: batch.length > 1 ? `Uploaded ${batch.length} items` : '',
          fileId,
        });

        createdFiles.push(db.prepare('SELECT * FROM files WHERE id = ?').get(fileId));
      }
    });

    tx();
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create file' });
    return;
  }

  for (const f of createdFiles as Array<{ id: string; path: string; name: string; is_folder: number; language: string }>) {
    syncMetaDocFileEvent(req.project!.id, branchId, req.user!.id, 'upsert', {
      id: f.id,
      path: f.path,
      name: f.name,
      isFolder: Boolean(f.is_folder),
      language: f.language,
    });
  }

  broadcastToProject(req.project!.id, 'tree:changed', { branchId });
  res.status(201).json({ files: createdFiles });
});

router.put('/:fileId', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const { branchId, fileId } = req.params;
  const content = String(req.body?.content ?? '');
  const baseVersion = Number(req.body?.baseVersion ?? 0);
  const baseContent = typeof req.body?.baseContent === 'string' ? req.body.baseContent : null;
  const commitMessage = String(req.body?.commitMessage ?? '').trim().slice(0, 200);
  const forceResolution = Boolean(req.body?.forceResolution);

  const file = db
    .prepare(
      `SELECT f.*, u.display_name AS updated_by_name
       FROM files f
       JOIN users u ON u.id = f.updated_by
       WHERE f.id = ? AND f.project_id = ? AND f.branch_id = ? AND f.is_deleted = 0`
    )
    .get(fileId, req.project!.id, branchId) as
    | {
        id: string;
        path: string;
        is_folder: number;
        content: string;
        version: number;
        updated_by: string;
        updated_by_name: string;
      }
    | undefined;

  if (!file || file.is_folder) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }

  if (file.content === content && baseVersion === file.version) {
    res.json({ file, unchanged: true });
    return;
  }

  // Conflict detection: never silently overwrite another collaborator's newer save!
  if (!forceResolution && baseVersion > 0 && baseVersion !== file.version) {
    let autoMergedContent: string | null = null;
    let hasOverlappingConflicts = true;

    if (baseContent !== null) {
      const merged = threeWayMerge(content, baseContent, file.content, 'Yours', file.updated_by_name);
      if (!merged.hasConflict && merged.merged !== null) {
        autoMergedContent = merged.merged;
        hasOverlappingConflicts = false;
      }
    }

    res.status(409).json({
      conflict: true,
      fileId: file.id,
      path: file.path,
      serverVersion: file.version,
      serverContent: file.content,
      serverUpdatedBy: file.updated_by_name,
      clientContent: content,
      baseVersion,
      autoMergedContent,
      hasOverlappingConflicts,
    });
    return;
  }

  const nextVersion = file.version + 1;
  const ts = nowIso();
  const patch = createTwoFilesPatch(file.path, file.path, file.content, content, `v${file.version}`, `v${nextVersion}`);

  const tx = db.transaction(() => {
    db.prepare('UPDATE files SET content = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
      content,
      nextVersion,
      req.user!.id,
      ts,
      file.id
    );

    recordActivity({
      projectId: req.project!.id,
      branchId,
      actorId: req.user!.id,
      actionType: 'file_edit',
      targetPath: file.path,
      summary: forceResolution
        ? `Resolved conflict and saved ${file.path} (v${nextVersion})`
        : `Edited ${file.path} (v${nextVersion})`,
      previousState: file.content,
      newState: content,
      commitMessage: commitMessage || patch.slice(0, 400),
      fileId: file.id,
    });

    // Automatic recovery checkpoint every 10 file versions
    if (nextVersion % 10 === 0) {
      createSnapshotRecord({
        projectId: req.project!.id,
        branchId,
        name: `Auto-checkpoint · ${file.path} v${nextVersion}`,
        description: `Automatic recovery point created on milestone edit of ${file.path}`,
        isAuto: true,
        createdBy: req.user!.id,
      });
    }
  });

  tx();

  applyExternalContentToYDoc(req.project!.id, branchId, file.id, content, req.user!.id, {
    skipActivity: true,
  });

  const updatedFile = db
    .prepare(
      `SELECT f.*, u.display_name AS updated_by_name, u.avatar_color AS updated_by_color
       FROM files f JOIN users u ON u.id = f.updated_by WHERE f.id = ?`
    )
    .get(file.id);

  broadcastToProject(req.project!.id, 'file:updated', {
    file: updatedFile,
    branchId,
    updatedBy: req.user,
  });

  res.json({ file: updatedFile });
});

router.patch('/:fileId/move', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const { branchId, fileId } = req.params;
  const targetPath = sanitizeRepoPath(String(req.body?.newPath ?? ''));
  if (!targetPath) {
    res.status(400).json({ error: 'Valid destination path is required.' });
    return;
  }

  const file = db
    .prepare('SELECT * FROM files WHERE id = ? AND project_id = ? AND branch_id = ? AND is_deleted = 0')
    .get(fileId, req.project!.id, branchId) as
    | { id: string; path: string; name: string; is_folder: number }
    | undefined;

  if (!file) {
    res.status(404).json({ error: 'File or folder not found.' });
    return;
  }

  if (file.path === targetPath) {
    res.json({ ok: true });
    return;
  }

  const collision = db
    .prepare('SELECT id FROM files WHERE project_id = ? AND branch_id = ? AND path = ? AND is_deleted = 0')
    .get(req.project!.id, branchId, targetPath);
  if (collision) {
    res.status(409).json({ error: `Destination "${targetPath}" already exists.` });
    return;
  }

  const oldDir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
  const newDir = targetPath.includes('/') ? targetPath.slice(0, targetPath.lastIndexOf('/')) : '';
  const isRenameOnly = oldDir === newDir;
  const newName = targetPath.split('/').pop() || targetPath;
  const ts = nowIso();

  const tx = db.transaction(() => {
    // Ensure parent folders exist for targetPath
    const parts = targetPath.split('/');
    for (let i = 1; i < parts.length; i++) {
      const parentPath = parts.slice(0, i).join('/');
      const existingFolder = db
        .prepare('SELECT id FROM files WHERE project_id = ? AND branch_id = ? AND path = ? AND is_deleted = 0')
        .get(req.project!.id, branchId, parentPath);
      if (!existingFolder) {
        db.prepare(
          `INSERT INTO files (id, project_id, branch_id, path, name, is_folder, content, language, version, is_deleted, updated_by, updated_at, created_at)
           VALUES (?, ?, ?, ?, ?, 1, '', 'folder', 1, 0, ?, ?, ?)`
        ).run(newId(), req.project!.id, branchId, parentPath, parts[i - 1], req.user!.id, ts, ts);
      }
    }

    db.prepare('UPDATE files SET path = ?, name = ?, language = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
      targetPath,
      newName,
      file.is_folder ? 'folder' : detectLanguage(targetPath),
      req.user!.id,
      ts,
      file.id
    );

    if (file.is_folder) {
      const children = db
        .prepare(
          `SELECT id, path FROM files
           WHERE project_id = ? AND branch_id = ? AND is_deleted = 0 AND path LIKE ?`
        )
        .all(req.project!.id, branchId, `${file.path}/%`) as Array<{ id: string; path: string }>;

      for (const child of children) {
        const updatedChildPath = `${targetPath}${child.path.slice(file.path.length)}`;
        db.prepare('UPDATE files SET path = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
          updatedChildPath,
          req.user!.id,
          ts,
          child.id
        );
      }
    }

    recordActivity({
      projectId: req.project!.id,
      branchId,
      actorId: req.user!.id,
      actionType: isRenameOnly ? 'file_rename' : 'file_move',
      targetPath,
      summary: `${isRenameOnly ? 'Renamed' : 'Moved'} ${file.path} to ${targetPath}`,
      previousState: file.path,
      newState: targetPath,
      fileId: file.id,
    });
  });

  tx();

  syncMetaDocFileEvent(req.project!.id, branchId, req.user!.id, 'upsert', {
    id: file.id,
    path: targetPath,
    name: newName,
    oldPath: file.path,
    isFolder: Boolean(file.is_folder),
    language: file.is_folder ? 'folder' : detectLanguage(targetPath),
  });

  broadcastToProject(req.project!.id, 'tree:changed', { branchId });
  res.json({ ok: true });
});

router.delete('/:fileId', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const { branchId, fileId } = req.params;
  const file = db
    .prepare('SELECT * FROM files WHERE id = ? AND project_id = ? AND branch_id = ? AND is_deleted = 0')
    .get(fileId, req.project!.id, branchId) as
    | { id: string; path: string; is_folder: number; content: string }
    | undefined;

  if (!file) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }

  if (!file.is_folder) {
    flushFileCheckpoint(makeFileDocKey(req.project!.id, branchId, file.id));
  }
  const latestRow = db.prepare('SELECT content FROM files WHERE id = ?').get(file.id) as
    | { content: string }
    | undefined;
  const contentBeforeDelete = latestRow?.content ?? file.content;

  const ts = nowIso();
  const tx = db.transaction(() => {
    createSnapshotRecord({
      projectId: req.project!.id,
      branchId,
      name: `Pre-delete recovery · ${file.path}`,
      description: `Automatic recovery point before deleting ${file.path}`,
      isAuto: true,
      createdBy: req.user!.id,
    });

    db.prepare('UPDATE files SET is_deleted = 1, deleted_at = ?, deleted_by = ? WHERE id = ?').run(
      ts,
      req.user!.id,
      file.id
    );

    if (file.is_folder) {
      db.prepare(
        `UPDATE files SET is_deleted = 1, deleted_at = ?, deleted_by = ?
         WHERE project_id = ? AND branch_id = ? AND is_deleted = 0 AND path LIKE ?`
      ).run(ts, req.user!.id, req.project!.id, branchId, `${file.path}/%`);
    }

    recordActivity({
      projectId: req.project!.id,
      branchId,
      actorId: req.user!.id,
      actionType: 'file_delete',
      targetPath: file.path,
      summary: `Deleted ${file.is_folder ? 'folder' : 'file'} ${file.path}`,
      previousState: contentBeforeDelete,
      fileId: file.id,
    });
  });

  tx();
  syncMetaDocFileEvent(req.project!.id, branchId, req.user!.id, 'delete', {
    id: file.id,
    path: file.path,
  });
  broadcastToProject(req.project!.id, 'tree:changed', { branchId });
  res.json({ ok: true });
});

router.post('/:fileId/recover', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const { branchId, fileId } = req.params;
  const file = db
    .prepare('SELECT * FROM files WHERE id = ? AND project_id = ? AND branch_id = ? AND is_deleted = 1')
    .get(fileId, req.project!.id, branchId) as
    | { id: string; path: string; name: string; is_folder: number; content: string; language: string }
    | undefined;

  if (!file) {
    res.status(404).json({ error: 'Deleted file not found.' });
    return;
  }

  let restorePath = file.path;
  const conflict = db
    .prepare('SELECT id FROM files WHERE project_id = ? AND branch_id = ? AND path = ? AND is_deleted = 0')
    .get(req.project!.id, branchId, restorePath);

  if (conflict) {
    const extIdx = restorePath.lastIndexOf('.');
    const suffix = `-recovered-${Date.now().toString().slice(-4)}`;
    restorePath = extIdx > 0 ? `${restorePath.slice(0, extIdx)}${suffix}${restorePath.slice(extIdx)}` : `${restorePath}${suffix}`;
  }

  const ts = nowIso();
  const tx = db.transaction(() => {
    db.prepare(
      'UPDATE files SET is_deleted = 0, deleted_at = NULL, deleted_by = NULL, path = ?, name = ?, updated_by = ?, updated_at = ? WHERE id = ?'
    ).run(restorePath, restorePath.split('/').pop() || restorePath, req.user!.id, ts, file.id);

    recordActivity({
      projectId: req.project!.id,
      branchId,
      actorId: req.user!.id,
      actionType: 'file_recover',
      targetPath: restorePath,
      summary: `Recovered deleted ${file.is_folder ? 'folder' : 'file'} ${restorePath}`,
      newState: file.content,
      fileId: file.id,
    });
  });

  tx();
  if (!file.is_folder) {
    applyExternalContentToYDoc(req.project!.id, branchId, file.id, file.content, req.user!.id, {
      skipActivity: true,
    });
  }
  syncMetaDocFileEvent(req.project!.id, branchId, req.user!.id, 'upsert', {
    id: file.id,
    path: restorePath,
    name: restorePath.split('/').pop() || restorePath,
    isFolder: Boolean(file.is_folder),
    language: file.language,
  });
  broadcastToProject(req.project!.id, 'tree:changed', { branchId });
  res.json({ ok: true, restoredPath: restorePath });
});

export default router;
