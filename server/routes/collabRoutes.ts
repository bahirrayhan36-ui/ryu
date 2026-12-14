import express from 'express';
import * as Y from 'yjs';
import { createTwoFilesPatch } from 'diff';
import {
  broadcastToProject,
  clearUserDisconnected,
  getOnlineMembers,
  getRecentlyDisconnectedMembers,
  markUserDisconnected,
} from '../collaboration.ts';
import { threeWayMerge } from '../mergeUtil.ts';
import { createSnapshotRecord, db, newId, nowIso, recordActivity } from '../db.ts';
import {
  applyExternalContentToYDoc,
  applyIncomingYjsUpdate,
  flushAllProjectCheckpoints,
  getOrLoadYDoc,
  makeFileDocKey,
  syncMetaDocFileEvent,
} from '../yjsEngine.ts';
import { requireAuth, requireProjectRole, ROLE_RANK, type AuthenticatedRequest } from '../permissions.ts';
import type { NoteCategory, TaskPriority, TaskStatus } from '../types.ts';

const router = express.Router({ mergeParams: true });

// ─── Branches & Merge ──────────────────────────────────────────────────────────

router.get('/branches', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const branches = db
    .prepare(
      `SELECT b.*, u.display_name AS created_by_name
       FROM branches b
       JOIN users u ON u.id = b.created_by
       WHERE b.project_id = ?
       ORDER BY b.is_default DESC, b.created_at ASC`
    )
    .all(req.project!.id);
  res.json({ branches });
});

router.post('/branches', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const rawName = String(req.body?.name ?? '').trim();
  const sourceBranchId = String(req.body?.sourceBranchId ?? req.project!.default_branch_id);

  if (!/^[a-zA-Z0-9._/-]{1,60}$/.test(rawName)) {
    res.status(400).json({ error: 'Branch name must be 1-60 valid characters (letters, numbers, ., _, /, -).' });
    return;
  }

  const existing = db
    .prepare('SELECT id FROM branches WHERE project_id = ? AND name = ?')
    .get(req.project!.id, rawName);
  if (existing) {
    res.status(409).json({ error: `Branch "${rawName}" already exists.` });
    return;
  }

  const sourceBranch = db
    .prepare('SELECT * FROM branches WHERE id = ? AND project_id = ?')
    .get(sourceBranchId, req.project!.id) as { id: string; name: string } | undefined;
  if (!sourceBranch) {
    res.status(404).json({ error: 'Source branch not found.' });
    return;
  }

  const newBranchId = newId();
  const ts = nowIso();

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO branches (id, project_id, name, base_branch_id, created_by, created_at, is_default)
       VALUES (?, ?, ?, ?, ?, ?, 0)`
    ).run(newBranchId, req.project!.id, rawName, sourceBranch.id, req.user!.id, ts);

    const sourceFiles = db
      .prepare('SELECT * FROM files WHERE project_id = ? AND branch_id = ? AND is_deleted = 0')
      .all(req.project!.id, sourceBranch.id) as Array<{
      path: string;
      name: string;
      is_folder: number;
      content: string;
      language: string;
    }>;

    for (const f of sourceFiles) {
      db.prepare(
        `INSERT INTO files (id, project_id, branch_id, path, name, is_folder, content, language, version, is_deleted, updated_by, updated_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`
      ).run(newId(), req.project!.id, newBranchId, f.path, f.name, f.is_folder, f.content, f.language, req.user!.id, ts, ts);
    }

    createSnapshotRecord({
      projectId: req.project!.id,
      branchId: newBranchId,
      name: `Branch created from ${sourceBranch.name}`,
      description: `Initial state of ${rawName}`,
      isAuto: true,
      createdBy: req.user!.id,
    });

    recordActivity({
      projectId: req.project!.id,
      branchId: newBranchId,
      actorId: req.user!.id,
      actionType: 'branch_create',
      summary: `Created branch "${rawName}" from "${sourceBranch.name}"`,
    });
  });

  tx();
  const branch = db.prepare('SELECT * FROM branches WHERE id = ?').get(newBranchId);
  broadcastToProject(req.project!.id, 'branches:updated', {});
  res.status(201).json({ branch });
});

router.get('/branches/:sourceId/compare/:targetId', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const { sourceId, targetId } = req.params;
  const sourceFiles = db
    .prepare('SELECT path, is_folder, content, language FROM files WHERE project_id = ? AND branch_id = ? AND is_deleted = 0')
    .all(req.project!.id, sourceId) as Array<{ path: string; is_folder: number; content: string; language: string }>;
  const targetFiles = db
    .prepare('SELECT path, is_folder, content, language FROM files WHERE project_id = ? AND branch_id = ? AND is_deleted = 0')
    .all(req.project!.id, targetId) as Array<{ path: string; is_folder: number; content: string; language: string }>;

  const sourceMap = new Map(sourceFiles.filter((f) => !f.is_folder).map((f) => [f.path, f.content]));
  const targetMap = new Map(targetFiles.filter((f) => !f.is_folder).map((f) => [f.path, f.content]));
  const allPaths = Array.from(new Set([...sourceMap.keys(), ...targetMap.keys()])).sort();

  const changes = allPaths
    .map((p) => {
      const s = sourceMap.get(p);
      const t = targetMap.get(p);
      if (s === t) return null;
      return {
        path: p,
        status: t === undefined ? 'added' : s === undefined ? 'deleted' : 'modified',
        sourceContent: s ?? '',
        targetContent: t ?? '',
        patch: createTwoFilesPatch(p, p, t ?? '', s ?? '', 'Target', 'Source'),
      };
    })
    .filter(Boolean);

  res.json({ changes });
});

router.post('/branches/:sourceId/merge', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const { sourceId } = req.params;
  const targetBranchId = String(req.body?.targetBranchId ?? req.project!.default_branch_id);
  const resolutions = (req.body?.resolutions ?? {}) as Record<string, string>;

  if (sourceId === targetBranchId) {
    res.status(400).json({ error: 'Source and target branches must be different.' });
    return;
  }

  const sourceBranch = db
    .prepare('SELECT * FROM branches WHERE id = ? AND project_id = ?')
    .get(sourceId, req.project!.id) as { id: string; name: string } | undefined;
  const targetBranch = db
    .prepare('SELECT * FROM branches WHERE id = ? AND project_id = ?')
    .get(targetBranchId, req.project!.id) as { id: string; name: string } | undefined;

  if (!sourceBranch || !targetBranch) {
    res.status(404).json({ error: 'Branch not found.' });
    return;
  }

  // Get first snapshot of source branch as common ancestor base
  const baseSnap = db
    .prepare('SELECT tree_json FROM snapshots WHERE project_id = ? AND branch_id = ? ORDER BY created_at ASC LIMIT 1')
    .get(req.project!.id, sourceBranch.id) as { tree_json: string } | undefined;

  const baseMap = new Map<string, string>();
  if (baseSnap) {
    const tree = JSON.parse(baseSnap.tree_json) as Array<{ path: string; is_folder: number; blob_hash: string | null }>;
    for (const entry of tree) {
      if (!entry.is_folder && entry.blob_hash) {
        const blob = db.prepare('SELECT content FROM file_blobs WHERE hash = ?').get(entry.blob_hash) as
          | { content: string }
          | undefined;
        baseMap.set(entry.path, blob?.content ?? '');
      }
    }
  }

  const sourceFiles = db
    .prepare('SELECT * FROM files WHERE project_id = ? AND branch_id = ? AND is_deleted = 0')
    .all(req.project!.id, sourceBranch.id) as Array<{
    id: string;
    path: string;
    name: string;
    is_folder: number;
    content: string;
    language: string;
  }>;
  const targetFiles = db
    .prepare('SELECT * FROM files WHERE project_id = ? AND branch_id = ? AND is_deleted = 0')
    .all(req.project!.id, targetBranch.id) as Array<{
    id: string;
    path: string;
    name: string;
    is_folder: number;
    content: string;
    language: string;
    version: number;
  }>;

  const sourceMap = new Map(sourceFiles.filter((f) => !f.is_folder).map((f) => [f.path, f]));
  const targetMap = new Map(targetFiles.filter((f) => !f.is_folder).map((f) => [f.path, f]));
  const allPaths = Array.from(new Set([...sourceMap.keys(), ...targetMap.keys()])).sort();

  const conflicts: Array<{ path: string; sourceContent: string; targetContent: string; mergedWithMarkers: string }> = [];
  const mergedFiles: Array<{ path: string; content: string; language: string }> = [];

  for (const p of allPaths) {
    const sFile = sourceMap.get(p);
    const tFile = targetMap.get(p);
    if (!sFile) continue; // Only merge additions & updates from source; don't delete target-only files silently

    if (!tFile) {
      mergedFiles.push({ path: p, content: sFile.content, language: sFile.language });
      continue;
    }

    if (sFile.content === tFile.content) continue;

    if (typeof resolutions[p] === 'string') {
      mergedFiles.push({ path: p, content: resolutions[p], language: sFile.language });
      continue;
    }

    const baseContent = baseMap.get(p) ?? '';
    if (tFile.content === baseContent) {
      mergedFiles.push({ path: p, content: sFile.content, language: sFile.language });
      continue;
    }
    if (sFile.content === baseContent) {
      continue; // Target changed, source unchanged
    }

    // Both modified relative to base -> try 3-way merge
    const merged = threeWayMerge(sFile.content, baseContent, tFile.content, sourceBranch.name, targetBranch.name);
    if (!merged.hasConflict && merged.merged !== null) {
      mergedFiles.push({ path: p, content: merged.merged, language: sFile.language });
    } else {
      conflicts.push({
        path: p,
        sourceContent: sFile.content,
        targetContent: tFile.content,
        mergedWithMarkers: merged.markerText,
      });
    }
  }

  if (conflicts.length > 0) {
    res.status(409).json({
      conflict: true,
      sourceBranch: sourceBranch.name,
      targetBranch: targetBranch.name,
      conflicts,
    });
    return;
  }

  const ts = nowIso();
  const tx = db.transaction(() => {
    createSnapshotRecord({
      projectId: req.project!.id,
      branchId: targetBranch.id,
      name: `Pre-merge · ${sourceBranch.name} → ${targetBranch.name}`,
      description: `Automatic safety snapshot before merging ${sourceBranch.name}`,
      isAuto: true,
      createdBy: req.user!.id,
    });

    for (const mf of mergedFiles) {
      const existing = targetMap.get(mf.path);
      if (existing) {
        db.prepare('UPDATE files SET content = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
          mf.content,
          existing.version + 1,
          req.user!.id,
          ts,
          existing.id
        );
      } else {
        const parts = mf.path.split('/');
        for (let i = 1; i < parts.length; i++) {
          const parentPath = parts.slice(0, i).join('/');
          const folder = db
            .prepare('SELECT id FROM files WHERE project_id = ? AND branch_id = ? AND path = ? AND is_deleted = 0')
            .get(req.project!.id, targetBranch.id, parentPath);
          if (!folder) {
            db.prepare(
              `INSERT INTO files (id, project_id, branch_id, path, name, is_folder, content, language, version, is_deleted, updated_by, updated_at, created_at)
               VALUES (?, ?, ?, ?, ?, 1, '', 'folder', 1, 0, ?, ?, ?)`
            ).run(newId(), req.project!.id, targetBranch.id, parentPath, parts[i - 1], req.user!.id, ts, ts);
          }
        }
        db.prepare(
          `INSERT INTO files (id, project_id, branch_id, path, name, is_folder, content, language, version, is_deleted, updated_by, updated_at, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1, 0, ?, ?, ?)`
        ).run(
          newId(),
          req.project!.id,
          targetBranch.id,
          mf.path,
          parts[parts.length - 1],
          mf.content,
          mf.language,
          req.user!.id,
          ts,
          ts
        );
      }
    }

    recordActivity({
      projectId: req.project!.id,
      branchId: targetBranch.id,
      actorId: req.user!.id,
      actionType: 'branch_merge',
      summary: `Merged "${sourceBranch.name}" into "${targetBranch.name}" (${mergedFiles.length} file${mergedFiles.length === 1 ? '' : 's'} updated)`,
    });
  });

  tx();

  for (const mf of mergedFiles) {
    const updatedRow = db
      .prepare('SELECT id, name, language FROM files WHERE project_id = ? AND branch_id = ? AND path = ? AND is_deleted = 0')
      .get(req.project!.id, targetBranch.id, mf.path) as
      | { id: string; name: string; language: string }
      | undefined;
    if (updatedRow) {
      applyExternalContentToYDoc(req.project!.id, targetBranch.id, updatedRow.id, mf.content, req.user!.id, {
        skipActivity: true,
      });
      syncMetaDocFileEvent(req.project!.id, targetBranch.id, req.user!.id, 'upsert', {
        id: updatedRow.id,
        path: mf.path,
        name: updatedRow.name,
        isFolder: false,
        language: updatedRow.language,
      });
    }
  }

  broadcastToProject(req.project!.id, 'tree:changed', { branchId: targetBranch.id });
  res.json({ ok: true, mergedCount: mergedFiles.length });
});

// ─── Real-Time Collaboration & Yjs Sync Endpoints ──────────────────────────────

router.post('/collab/join', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const branchId = String(req.body?.branchId ?? req.project!.default_branch_id);
  clearUserDisconnected(req.project!.id, req.user!.id);

  res.json({
    ok: true,
    projectId: req.project!.id,
    branchId,
    role: req.memberRole,
    canEdit: ROLE_RANK[req.memberRole!] >= ROLE_RANK.editor,
    wsEndpoints: {
      presence: '/ws',
      yjs: '/ws/yjs',
    },
    onlineMembers: getOnlineMembers(req.project!.id),
    recentlyDisconnected: getRecentlyDisconnectedMembers(req.project!.id),
  });
});

router.post('/collab/leave', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  flushAllProjectCheckpoints(req.project!.id);
  const lastFilePath = typeof req.body?.filePath === 'string' ? req.body.filePath : null;
  markUserDisconnected(req.project!.id, req.user!, req.memberRole!, lastFilePath);
  res.json({ ok: true });
});

router.get('/collab/presence', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  res.json({
    onlineMembers: getOnlineMembers(req.project!.id),
    recentlyDisconnected: getRecentlyDisconnectedMembers(req.project!.id),
  });
});

router.get('/branches/:branchId/files/:fileId/yjs', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const { branchId, fileId } = req.params;
  const docKey = makeFileDocKey(req.project!.id, branchId, fileId);
  const managed = getOrLoadYDoc(docKey);
  if (!managed) {
    res.status(404).json({ error: 'Collaborative file document not found.' });
    return;
  }

  const stateUpdate = Y.encodeStateAsUpdate(managed.ydoc);
  const stateVector = Y.encodeStateVector(managed.ydoc);
  res.json({
    docKey,
    latestSeq: managed.latestSeq,
    contentLength: managed.ydoc.getText('content').length,
    stateVectorBase64: Buffer.from(stateVector).toString('base64'),
    updateBase64: Buffer.from(stateUpdate).toString('base64'),
  });
});

router.post('/branches/:branchId/files/:fileId/yjs/sync', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const { branchId, fileId } = req.params;
  const docKey = makeFileDocKey(req.project!.id, branchId, fileId);
  const managed = getOrLoadYDoc(docKey);
  if (!managed) {
    res.status(404).json({ error: 'Collaborative file document not found.' });
    return;
  }

  const incomingUpdateB64 = typeof req.body?.updateBase64 === 'string' ? req.body.updateBase64 : null;
  const clientSvB64 = typeof req.body?.stateVectorBase64 === 'string' ? req.body.stateVectorBase64 : null;

  if (incomingUpdateB64) {
    if (ROLE_RANK[req.memberRole!] < ROLE_RANK.editor) {
      res.status(403).json({ error: 'Write permission required to apply Yjs updates.' });
      return;
    }
    const rawUpdate = new Uint8Array(Buffer.from(incomingUpdateB64, 'base64'));
    if (rawUpdate.byteLength > 1024 * 1024) {
      res.status(413).json({ error: 'Update payload too large.' });
      return;
    }
    applyIncomingYjsUpdate(docKey, rawUpdate, req.user!.id);
  }

  const diff = clientSvB64
    ? Y.encodeStateAsUpdate(managed.ydoc, new Uint8Array(Buffer.from(clientSvB64, 'base64')))
    : Y.encodeStateAsUpdate(managed.ydoc);

  res.json({
    docKey,
    latestSeq: managed.latestSeq,
    serverStateVectorBase64: Buffer.from(Y.encodeStateVector(managed.ydoc)).toString('base64'),
    diffBase64: Buffer.from(diff).toString('base64'),
  });
});

// ─── Project Notes & Documentation ─────────────────────────────────────────────

router.get('/notes', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const notes = db
    .prepare(
      `SELECT n.*, u.display_name AS author_name, u.avatar_color AS author_color
       FROM notes n
       JOIN users u ON u.id = n.author_id
       WHERE n.project_id = ?
       ORDER BY n.updated_at DESC`
    )
    .all(req.project!.id);
  res.json({ notes });
});

router.post('/notes', requireAuth, requireProjectRole('reviewer'), (req: AuthenticatedRequest, res) => {
  const title = String(req.body?.title ?? '').trim();
  const content = String(req.body?.content ?? '').trim();
  const category = String(req.body?.category ?? 'general') as NoteCategory;
  const filePath = req.body?.filePath ? String(req.body.filePath).trim() : null;
  const lineNumber = typeof req.body?.lineNumber === 'number' ? req.body.lineNumber : null;
  const eventId = req.body?.eventId ? String(req.body.eventId).trim() : null;

  const allowedCategories: NoteCategory[] = [
    'general',
    'architecture',
    'docs',
    'instructions',
    'bug',
    'todo',
    'meeting',
    'discovery',
  ];

  if (!title || !content) {
    res.status(400).json({ error: 'Note title and Markdown content are required.' });
    return;
  }
  if (!allowedCategories.includes(category)) {
    res.status(400).json({ error: 'Invalid note category.' });
    return;
  }

  let resolvedFilePath = filePath;
  if (eventId) {
    const evRow = db
      .prepare('SELECT id, target_path FROM activity_logs WHERE id = ? AND project_id = ?')
      .get(eventId, req.project!.id) as { id: string; target_path: string } | undefined;
    if (!evRow) {
      res.status(404).json({ error: 'Referenced activity event not found in this project.' });
      return;
    }
    if (!resolvedFilePath && evRow.target_path) {
      resolvedFilePath = evRow.target_path;
    }
  }

  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO notes (id, project_id, category, title, content, file_path, line_number, event_id, author_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, req.project!.id, category, title.slice(0, 140), content, resolvedFilePath, lineNumber, eventId, req.user!.id, ts, ts);

  recordActivity({
    projectId: req.project!.id,
    actorId: req.user!.id,
    actionType: 'note_create',
    targetPath: resolvedFilePath ?? '',
    summary: `Added ${category} note "${title}"`,
    metadataJson: eventId ? JSON.stringify({ linkedEventId: eventId }) : null,
  });

  const note = db
    .prepare(
      `SELECT n.*, u.display_name AS author_name, u.avatar_color AS author_color
       FROM notes n JOIN users u ON u.id = n.author_id WHERE n.id = ?`
    )
    .get(id);

  broadcastToProject(req.project!.id, 'note:updated', { note });
  res.status(201).json({ note });
});

router.delete('/notes/:noteId', requireAuth, requireProjectRole('reviewer'), (req: AuthenticatedRequest, res) => {
  const note = db
    .prepare('SELECT author_id FROM notes WHERE id = ? AND project_id = ?')
    .get(req.params.noteId, req.project!.id) as { author_id: string } | undefined;

  if (!note) {
    res.status(404).json({ error: 'Note not found.' });
    return;
  }
  if (note.author_id !== req.user!.id && ROLE_RANK[req.memberRole!] < ROLE_RANK.admin) {
    res.status(403).json({ error: 'Only the note author or an administrator can delete this note.' });
    return;
  }

  db.prepare('DELETE FROM notes WHERE id = ?').run(req.params.noteId);
  broadcastToProject(req.project!.id, 'note:updated', {});
  res.json({ ok: true });
});

// ─── Tasks ─────────────────────────────────────────────────────────────────────

router.get('/tasks', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const tasks = db
    .prepare(
      `SELECT t.*,
              creator.display_name AS created_by_name,
              assignee.display_name AS assignee_name,
              assignee.avatar_color AS assignee_color
       FROM tasks t
       JOIN users creator ON creator.id = t.created_by
       LEFT JOIN users assignee ON assignee.id = t.assignee_id
       WHERE t.project_id = ?
       ORDER BY t.updated_at DESC`
    )
    .all(req.project!.id);
  res.json({ tasks });
});

router.post('/tasks', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const title = String(req.body?.title ?? '').trim();
  const description = String(req.body?.description ?? '').trim();
  const priority = (String(req.body?.priority ?? 'medium') as TaskPriority);
  const assigneeId = req.body?.assigneeId ? String(req.body.assigneeId) : null;
  const linkedFilePath = req.body?.linkedFilePath ? String(req.body.linkedFilePath) : null;

  if (!title) {
    res.status(400).json({ error: 'Task title is required.' });
    return;
  }
  if (!['low', 'medium', 'high', 'urgent'].includes(priority)) {
    res.status(400).json({ error: 'Invalid task priority.' });
    return;
  }

  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO tasks (id, project_id, title, description, status, priority, assignee_id, created_by, linked_file_path, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?)`
  ).run(id, req.project!.id, title.slice(0, 140), description, priority, assigneeId, req.user!.id, linkedFilePath, ts, ts);

  recordActivity({
    projectId: req.project!.id,
    actorId: req.user!.id,
    actionType: 'task_create',
    targetPath: linkedFilePath ?? '',
    summary: `Created task "${title}" (${priority})`,
  });

  const task = db
    .prepare(
      `SELECT t.*, creator.display_name AS created_by_name, assignee.display_name AS assignee_name, assignee.avatar_color AS assignee_color
       FROM tasks t JOIN users creator ON creator.id = t.created_by LEFT JOIN users assignee ON assignee.id = t.assignee_id
       WHERE t.id = ?`
    )
    .get(id);

  broadcastToProject(req.project!.id, 'task:updated', { task });
  res.status(201).json({ task });
});

router.patch('/tasks/:taskId', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const task = db
    .prepare('SELECT * FROM tasks WHERE id = ? AND project_id = ?')
    .get(req.params.taskId, req.project!.id) as
    | { id: string; title: string; status: TaskStatus; priority: TaskPriority; assignee_id: string | null }
    | undefined;

  if (!task) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }

  const status = (req.body?.status ?? task.status) as TaskStatus;
  const priority = (req.body?.priority ?? task.priority) as TaskPriority;
  const assigneeId = req.body?.assigneeId !== undefined ? (req.body.assigneeId || null) : task.assignee_id;

  if (!['todo', 'in_progress', 'review', 'done'].includes(status)) {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }

  db.prepare('UPDATE tasks SET status = ?, priority = ?, assignee_id = ?, updated_at = ? WHERE id = ?').run(
    status,
    priority,
    assigneeId,
    nowIso(),
    task.id
  );

  recordActivity({
    projectId: req.project!.id,
    actorId: req.user!.id,
    actionType: 'task_update',
    summary: `Updated task "${task.title}" → ${status.replace('_', ' ')}`,
  });

  broadcastToProject(req.project!.id, 'task:updated', {});
  res.json({ ok: true });
});

// ─── Change Suggestions & Code Reviews ─────────────────────────────────────────

router.get('/suggestions', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const suggestions = db
    .prepare(
      `SELECT cs.*, author.display_name AS author_name, author.avatar_color AS author_color,
              reviewer.display_name AS reviewer_name
       FROM change_suggestions cs
       JOIN users author ON author.id = cs.author_id
       LEFT JOIN users reviewer ON reviewer.id = cs.reviewer_id
       WHERE cs.project_id = ?
       ORDER BY cs.updated_at DESC`
    )
    .all(req.project!.id) as Array<{
    id: string;
    file_path: string;
    base_content: string;
    proposed_content: string;
  }>;

  const comments = db
    .prepare(
      `SELECT rc.*, u.display_name AS author_name, u.avatar_color AS author_color
       FROM review_comments rc
       JOIN users u ON u.id = rc.author_id
       JOIN change_suggestions cs ON cs.id = rc.suggestion_id
       WHERE cs.project_id = ?
       ORDER BY rc.created_at ASC`
    )
    .all(req.project!.id) as Array<{ suggestion_id: string }>;

  const commentMap = new Map<string, unknown[]>();
  for (const c of comments) {
    const list = commentMap.get(c.suggestion_id) ?? [];
    list.push(c);
    commentMap.set(c.suggestion_id, list);
  }

  res.json({
    suggestions: suggestions.map((s) => ({
      ...s,
      patch: createTwoFilesPatch(s.file_path, s.file_path, s.base_content, s.proposed_content, 'Current', 'Proposed'),
      comments: commentMap.get(s.id) ?? [],
    })),
  });
});

router.post('/suggestions', requireAuth, requireProjectRole('reviewer'), (req: AuthenticatedRequest, res) => {
  const fileId = String(req.body?.fileId ?? '');
  const branchId = String(req.body?.branchId ?? '');
  const title = String(req.body?.title ?? '').trim();
  const description = String(req.body?.description ?? '').trim();
  const proposedContent = String(req.body?.proposedContent ?? '');

  if (!title || !fileId || !branchId) {
    res.status(400).json({ error: 'Suggestion title, file, and branch are required.' });
    return;
  }

  const file = db
    .prepare('SELECT * FROM files WHERE id = ? AND project_id = ? AND branch_id = ? AND is_deleted = 0')
    .get(fileId, req.project!.id, branchId) as
    | { id: string; path: string; content: string; version: number }
    | undefined;

  if (!file) {
    res.status(404).json({ error: 'Target file not found.' });
    return;
  }

  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO change_suggestions
      (id, project_id, branch_id, file_id, file_path, title, description, proposed_content, base_content, base_version, status, author_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`
  ).run(
    id,
    req.project!.id,
    branchId,
    file.id,
    file.path,
    title.slice(0, 140),
    description,
    proposedContent,
    file.content,
    file.version,
    req.user!.id,
    ts,
    ts
  );

  recordActivity({
    projectId: req.project!.id,
    branchId,
    actorId: req.user!.id,
    actionType: 'review_create',
    targetPath: file.path,
    summary: `Proposed change "${title}" on ${file.path}`,
  });

  broadcastToProject(req.project!.id, 'suggestion:updated', {});
  res.status(201).json({ id });
});

router.post('/suggestions/:suggestionId/comments', requireAuth, requireProjectRole('reviewer'), (req: AuthenticatedRequest, res) => {
  const body = String(req.body?.body ?? '').trim();
  const lineNumber = typeof req.body?.lineNumber === 'number' ? req.body.lineNumber : null;
  if (!body) {
    res.status(400).json({ error: 'Comment text is required.' });
    return;
  }

  const exists = db
    .prepare('SELECT id FROM change_suggestions WHERE id = ? AND project_id = ?')
    .get(req.params.suggestionId, req.project!.id);
  if (!exists) {
    res.status(404).json({ error: 'Suggestion not found.' });
    return;
  }

  db.prepare(
    `INSERT INTO review_comments (id, suggestion_id, author_id, body, line_number, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(newId(), req.params.suggestionId, req.user!.id, body, lineNumber, nowIso());

  broadcastToProject(req.project!.id, 'suggestion:updated', {});
  res.status(201).json({ ok: true });
});

router.post('/suggestions/:suggestionId/decision', requireAuth, requireProjectRole('reviewer'), (req: AuthenticatedRequest, res) => {
  const action = String(req.body?.action ?? '');
  const reviewNote = String(req.body?.reviewNote ?? '').trim();

  if (!['approve', 'reject', 'apply'].includes(action)) {
    res.status(400).json({ error: 'Invalid review action.' });
    return;
  }

  if (action === 'apply' && ROLE_RANK[req.memberRole!] < ROLE_RANK.editor) {
    res.status(403).json({ error: 'Applying approved suggestions to project files requires Editor role or higher.' });
    return;
  }

  const suggestion = db
    .prepare('SELECT * FROM change_suggestions WHERE id = ? AND project_id = ?')
    .get(req.params.suggestionId, req.project!.id) as
    | {
        id: string;
        branch_id: string;
        file_id: string;
        file_path: string;
        title: string;
        proposed_content: string;
        status: string;
      }
    | undefined;

  if (!suggestion) {
    res.status(404).json({ error: 'Suggestion not found.' });
    return;
  }

  const ts = nowIso();
  const tx = db.transaction(() => {
    if (action === 'approve' || action === 'reject') {
      const nextStatus = action === 'approve' ? 'approved' : 'rejected';
      db.prepare(
        'UPDATE change_suggestions SET status = ?, reviewer_id = ?, review_note = ?, updated_at = ? WHERE id = ?'
      ).run(nextStatus, req.user!.id, reviewNote, ts, suggestion.id);

      recordActivity({
        projectId: req.project!.id,
        branchId: suggestion.branch_id,
        actorId: req.user!.id,
        actionType: 'review_decision',
        targetPath: suggestion.file_path,
        summary: `${action === 'approve' ? 'Approved' : 'Rejected'} suggestion "${suggestion.title}"`,
        commitMessage: reviewNote,
      });
    } else if (action === 'apply') {
      const file = db
        .prepare('SELECT id, content, version FROM files WHERE id = ? AND is_deleted = 0')
        .get(suggestion.file_id) as { id: string; content: string; version: number } | undefined;

      if (!file) {
        throw new Error('Target file no longer exists.');
      }

      db.prepare('UPDATE files SET content = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
        suggestion.proposed_content,
        file.version + 1,
        req.user!.id,
        ts,
        file.id
      );

      db.prepare("UPDATE change_suggestions SET status = 'applied', reviewer_id = ?, updated_at = ? WHERE id = ?").run(
        req.user!.id,
        ts,
        suggestion.id
      );

      recordActivity({
        projectId: req.project!.id,
        branchId: suggestion.branch_id,
        actorId: req.user!.id,
        actionType: 'file_edit',
        targetPath: suggestion.file_path,
        summary: `Applied reviewed suggestion "${suggestion.title}" to ${suggestion.file_path}`,
        previousState: file.content,
        newState: suggestion.proposed_content,
        commitMessage: `Applied suggestion ${suggestion.id}`,
      });
    }
  });

  try {
    tx();
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update suggestion' });
    return;
  }

  broadcastToProject(req.project!.id, 'suggestion:updated', {});
  if (action === 'apply') {
    applyExternalContentToYDoc(
      req.project!.id,
      suggestion.branch_id,
      suggestion.file_id,
      suggestion.proposed_content,
      req.user!.id,
      { skipActivity: true }
    );
    broadcastToProject(req.project!.id, 'tree:changed', { branchId: suggestion.branch_id });
  }
  res.json({ ok: true });
});

export default router;
