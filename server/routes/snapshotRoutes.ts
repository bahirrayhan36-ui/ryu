import express from 'express';
import { createTwoFilesPatch, diffLines, structuredPatch } from 'diff';
import { broadcastToProject } from '../collaboration.ts';
import {
  createSnapshotRecord,
  db,
  detectLanguage,
  getBlob,
  newId,
  nowIso,
  recordActivity,
  storeBlob,
} from '../db.ts';
import {
  applyExternalContentToYDoc,
  flushAllProjectCheckpoints,
  reconstructFileAtSeq,
  syncMetaDocFileEvent,
} from '../yjsEngine.ts';
import { requireAuth, requireProjectRole, type AuthenticatedRequest } from '../permissions.ts';
import type { ActivityLogRow, SnapshotTreeEntry } from '../types.ts';

const router = express.Router({ mergeParams: true });

interface HydratedReplayFile {
  path: string;
  content: string;
  language: string;
  isFolder?: boolean;
}

interface ActivityJoinedRow extends ActivityLogRow {
  actor_name: string;
  actor_username: string;
  actor_color: string;
  branch_name?: string | null;
}

function reconstructBranchFrames(projectId: string, branchId: string) {
  const events = db
    .prepare(
      `SELECT a.id, a.project_id, a.branch_id, a.actor_id, a.action_type, a.target_path, a.summary,
              a.previous_state, a.new_state, a.commit_message, a.file_id, a.yjs_seq, a.metadata_json, a.created_at,
              u.display_name AS actor_name, u.username AS actor_username, u.avatar_color AS actor_color
       FROM activity_logs a
       JOIN users u ON u.id = a.actor_id
       WHERE a.project_id = ? AND (a.branch_id = ? OR a.branch_id IS NULL)
       ORDER BY a.created_at ASC, a.rowid ASC`
    )
    .all(projectId, branchId) as ActivityJoinedRow[];

  const snapshots = db
    .prepare(
      `SELECT id, name, description, is_auto, created_at, tree_json
       FROM snapshots
       WHERE project_id = ? AND branch_id = ?
       ORDER BY created_at ASC, rowid ASC`
    )
    .all(projectId, branchId) as Array<{
    id: string;
    name: string;
    description: string;
    is_auto: number;
    created_at: string;
    tree_json: string;
  }>;

  const initialFiles = new Map<string, string>();
  if (snapshots.length > 0) {
    const firstTree = JSON.parse(snapshots[0].tree_json) as SnapshotTreeEntry[];
    for (const entry of firstTree) {
      if (!entry.is_folder && entry.blob_hash) {
        initialFiles.set(entry.path, getBlob(entry.blob_hash));
      }
    }
  }

  const currentMap = new Map<string, string>(initialFiles);
  const frames = events.map((ev, index) => {
    let resolvedNewState = ev.new_state;
    if (
      ev.action_type === 'file_edit' &&
      resolvedNewState === null &&
      ev.file_id &&
      typeof ev.yjs_seq === 'number'
    ) {
      resolvedNewState = reconstructFileAtSeq(projectId, branchId, ev.file_id, ev.yjs_seq);
    }

    if (
      ev.action_type === 'file_create' ||
      ev.action_type === 'file_edit' ||
      ev.action_type === 'file_recover'
    ) {
      if (ev.target_path && resolvedNewState !== null) {
        currentMap.set(ev.target_path, resolvedNewState);
      }
    } else if (ev.action_type === 'file_delete' && ev.target_path) {
      currentMap.delete(ev.target_path);
    } else if (
      (ev.action_type === 'file_rename' || ev.action_type === 'file_move') &&
      ev.previous_state &&
      ev.new_state
    ) {
      const oldContent = currentMap.get(ev.previous_state);
      if (oldContent !== undefined) {
        currentMap.delete(ev.previous_state);
        currentMap.set(ev.new_state, oldContent);
      }
    } else if (ev.action_type === 'snapshot_restore') {
      let restoredHandled = false;
      if (ev.metadata_json) {
        try {
          const meta = JSON.parse(ev.metadata_json) as {
            restoredFiles?: Array<{ path: string; content: string }>;
            snapshotId?: string;
          };
          if (Array.isArray(meta.restoredFiles)) {
            currentMap.clear();
            for (const rf of meta.restoredFiles) {
              currentMap.set(rf.path, rf.content);
            }
            restoredHandled = true;
          } else if (meta.snapshotId) {
            const found = snapshots.find((s) => s.id === meta.snapshotId);
            if (found) {
              currentMap.clear();
              const tree = JSON.parse(found.tree_json) as SnapshotTreeEntry[];
              for (const entry of tree) {
                if (!entry.is_folder && entry.blob_hash) {
                  currentMap.set(entry.path, getBlob(entry.blob_hash));
                }
              }
              restoredHandled = true;
            }
          }
        } catch {
          // ignore malformed metadata
        }
      }
      if (!restoredHandled) {
        const snapIdMatch = ev.commit_message.match(/Restored from snapshot ([a-z0-9-]+)/i);
        const restoredSnap = snapIdMatch ? snapshots.find((s) => s.id === snapIdMatch[1]) : undefined;
        if (restoredSnap) {
          currentMap.clear();
          const tree = JSON.parse(restoredSnap.tree_json) as SnapshotTreeEntry[];
          for (const entry of tree) {
            if (!entry.is_folder && entry.blob_hash) {
              currentMap.set(entry.path, getBlob(entry.blob_hash));
            }
          }
        }
      }
    }

    const patch =
      ev.target_path && (ev.previous_state !== null || resolvedNewState !== null)
        ? createTwoFilesPatch(
            ev.target_path,
            ev.target_path,
            ev.previous_state ?? '',
            resolvedNewState ?? '',
            'Before',
            'After'
          )
        : '';

    return {
      step: index + 1,
      event: {
        ...ev,
        new_state: resolvedNewState,
      },
      patch,
      filesAtStep: Array.from(currentMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([filePath, content]) => ({
          path: filePath,
          content,
          language: detectLanguage(filePath),
        })),
    };
  });

  return { events, snapshots, frames };
}

function countLineDiff(beforeText: string, afterText: string): { addedLines: number; removedLines: number } {
  let addedLines = 0;
  let removedLines = 0;
  for (const part of diffLines(beforeText, afterText)) {
    const count = part.count ?? 0;
    if (part.added) addedLines += count;
    else if (part.removed) removedLines += count;
  }
  return { addedLines, removedLines };
}

function computeRestorePreview(
  projectId: string,
  branchId: string,
  targetFiles: HydratedReplayFile[]
) {
  const currentRows = db
    .prepare(
      `SELECT id, path, name, is_folder, content, language
       FROM files
       WHERE project_id = ? AND branch_id = ? AND is_deleted = 0
       ORDER BY path ASC`
    )
    .all(projectId, branchId) as Array<{
    id: string;
    path: string;
    name: string;
    is_folder: number;
    content: string;
    language: string;
  }>;

  const currentMap = new Map(currentRows.filter((f) => !f.is_folder).map((f) => [f.path, f.content]));
  const targetMap = new Map(targetFiles.filter((f) => !f.isFolder).map((f) => [f.path, f.content]));
  const allPaths = Array.from(new Set([...currentMap.keys(), ...targetMap.keys()])).sort();

  let added = 0;
  let modified = 0;
  let deleted = 0;
  let unchanged = 0;

  const changes: Array<{
    path: string;
    status: 'added' | 'modified' | 'deleted';
    currentContent: string;
    restoredContent: string;
    addedLines: number;
    removedLines: number;
    patch: string;
  }> = [];

  for (const p of allPaths) {
    const cur = currentMap.get(p);
    const tgt = targetMap.get(p);
    if (cur === tgt) {
      unchanged += 1;
      continue;
    }
    const status = cur === undefined ? 'added' : tgt === undefined ? 'deleted' : 'modified';
    if (status === 'added') added += 1;
    else if (status === 'deleted') deleted += 1;
    else modified += 1;

    const counts = countLineDiff(cur ?? '', tgt ?? '');
    changes.push({
      path: p,
      status,
      currentContent: cur ?? '',
      restoredContent: tgt ?? '',
      addedLines: counts.addedLines,
      removedLines: counts.removedLines,
      patch: createTwoFilesPatch(p, p, cur ?? '', tgt ?? '', 'Current Live', 'Target State'),
    });
  }

  return {
    summary: { added, modified, deleted, unchanged },
    changes,
  };
}

function executeNonDestructiveRestore(params: {
  projectId: string;
  branchId: string;
  actorId: string;
  targetEntries: SnapshotTreeEntry[];
  targetLabel: string;
  restoreMeta: Record<string, unknown>;
  commitMessage: string;
}): { safetySnapshotId: string; eventId: string } {
  const { projectId, branchId, actorId, targetEntries, targetLabel, restoreMeta, commitMessage } = params;
  flushAllProjectCheckpoints(projectId);

  const ts = nowIso();
  const hydratedEntries = targetEntries.map((entry) => ({
    ...entry,
    content: entry.blob_hash ? getBlob(entry.blob_hash) : '',
  }));

  const existingBeforeRestore = db
    .prepare('SELECT id, path, is_folder, is_deleted FROM files WHERE project_id = ? AND branch_id = ?')
    .all(projectId, branchId) as Array<{ id: string; path: string; is_folder: number; is_deleted: number }>;

  let safetySnapshotId = '';
  let eventId = '';

  const affectedFiles: Array<{
    action: 'upsert' | 'delete';
    id: string;
    path: string;
    name: string;
    isFolder: boolean;
    language: string;
    content: string;
  }> = [];

  const tx = db.transaction(() => {
    const safety = createSnapshotRecord({
      projectId,
      branchId,
      name: `Pre-restore safety checkpoint`,
      description: `Automatic backup created before restoring ${targetLabel}`,
      isAuto: true,
      createdBy: actorId,
    });
    safetySnapshotId = safety.id;

    const targetPaths = new Set(hydratedEntries.map((t) => t.path));
    for (const row of existingBeforeRestore) {
      if (!targetPaths.has(row.path) && !row.is_deleted) {
        db.prepare('UPDATE files SET is_deleted = 1, deleted_at = ?, deleted_by = ? WHERE id = ?').run(
          ts,
          actorId,
          row.id
        );
        affectedFiles.push({
          action: 'delete',
          id: row.id,
          path: row.path,
          name: row.path.split('/').pop() || row.path,
          isFolder: Boolean(row.is_folder),
          language: 'plaintext',
          content: '',
        });
      }
    }

    for (const entry of hydratedEntries) {
      const existing = db
        .prepare('SELECT id, version FROM files WHERE project_id = ? AND branch_id = ? AND path = ?')
        .get(projectId, branchId, entry.path) as { id: string; version: number } | undefined;

      if (existing) {
        db.prepare(
          `UPDATE files SET content = ?, is_folder = ?, language = ?, version = ?, is_deleted = 0, deleted_at = NULL, deleted_by = NULL, updated_by = ?, updated_at = ?
           WHERE id = ?`
        ).run(entry.content, entry.is_folder, entry.language, existing.version + 1, actorId, ts, existing.id);
        affectedFiles.push({
          action: 'upsert',
          id: existing.id,
          path: entry.path,
          name: entry.name,
          isFolder: Boolean(entry.is_folder),
          language: entry.language,
          content: entry.content,
        });
      } else {
        const newFileId = newId();
        db.prepare(
          `INSERT INTO files (id, project_id, branch_id, path, name, is_folder, content, language, version, is_deleted, updated_by, updated_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`
        ).run(
          newFileId,
          projectId,
          branchId,
          entry.path,
          entry.name,
          entry.is_folder,
          entry.content,
          entry.language,
          actorId,
          ts,
          ts
        );
        affectedFiles.push({
          action: 'upsert',
          id: newFileId,
          path: entry.path,
          name: entry.name,
          isFolder: Boolean(entry.is_folder),
          language: entry.language,
          content: entry.content,
        });
      }
    }

    // Never erase subsequent history: record restoration as a brand new event
    eventId = recordActivity({
      projectId,
      branchId,
      actorId,
      actionType: 'snapshot_restore',
      summary: `Restored workspace to ${targetLabel}`,
      commitMessage,
      metadataJson: JSON.stringify({
        ...restoreMeta,
        safetySnapshotId,
        restoredFiles: hydratedEntries
          .filter((e) => !e.is_folder)
          .map((e) => ({ path: e.path, content: e.content })),
      }),
      createdAt: ts,
    });
  });

  tx();

  // Propagate restored contents to live Yjs documents & connected clients
  for (const item of affectedFiles) {
    if (item.action === 'delete') {
      syncMetaDocFileEvent(projectId, branchId, actorId, 'delete', {
        id: item.id,
        path: item.path,
      });
    } else {
      if (!item.isFolder) {
        applyExternalContentToYDoc(projectId, branchId, item.id, item.content, actorId, {
          skipActivity: true,
        });
      }
      syncMetaDocFileEvent(projectId, branchId, actorId, 'upsert', {
        id: item.id,
        path: item.path,
        name: item.name,
        isFolder: item.isFolder,
        language: item.language,
      });
    }
  }

  broadcastToProject(projectId, 'tree:changed', { branchId, restored: true });
  return { safetySnapshotId, eventId };
}

// ─── Snapshots ─────────────────────────────────────────────────────────────────

router.get('/snapshots', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const branchId = typeof req.query.branchId === 'string' ? req.query.branchId : null;
  const rows = db
    .prepare(
      `SELECT s.id, s.project_id, s.branch_id, s.name, s.description, s.is_auto, s.created_by, s.created_at, s.tree_json,
              u.display_name AS created_by_name, b.name AS branch_name
       FROM snapshots s
       JOIN users u ON u.id = s.created_by
       JOIN branches b ON b.id = s.branch_id
       WHERE s.project_id = ? ${branchId ? 'AND s.branch_id = ?' : ''}
       ORDER BY s.created_at DESC
       LIMIT 100`
    )
    .all(...(branchId ? [req.project!.id, branchId] : [req.project!.id])) as Array<{
    id: string;
    project_id: string;
    branch_id: string;
    name: string;
    description: string;
    is_auto: number;
    created_by: string;
    created_at: string;
    tree_json: string;
    created_by_name: string;
    branch_name: string;
  }>;

  res.json({
    snapshots: rows.map((r) => {
      const tree = JSON.parse(r.tree_json) as SnapshotTreeEntry[];
      return {
        id: r.id,
        project_id: r.project_id,
        branch_id: r.branch_id,
        branch_name: r.branch_name,
        name: r.name,
        description: r.description,
        is_auto: Boolean(r.is_auto),
        created_by: r.created_by,
        created_by_name: r.created_by_name,
        created_at: r.created_at,
        fileCount: tree.filter((t) => !t.is_folder).length,
      };
    }),
  });
});

router.post('/snapshots', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const branchId = String(req.body?.branchId ?? req.project!.default_branch_id);
  const name = String(req.body?.name ?? '').trim();
  const description = String(req.body?.description ?? '').trim().slice(0, 400);

  if (!name || name.length > 100) {
    res.status(400).json({ error: 'Snapshot name is required (max 100 characters).' });
    return;
  }

  const branch = db
    .prepare('SELECT id, name FROM branches WHERE id = ? AND project_id = ?')
    .get(branchId, req.project!.id) as { id: string; name: string } | undefined;
  if (!branch) {
    res.status(404).json({ error: 'Branch not found.' });
    return;
  }

  flushAllProjectCheckpoints(req.project!.id);

  const created = createSnapshotRecord({
    projectId: req.project!.id,
    branchId,
    name,
    description,
    isAuto: false,
    createdBy: req.user!.id,
  });

  recordActivity({
    projectId: req.project!.id,
    branchId,
    actorId: req.user!.id,
    actionType: 'snapshot_create',
    summary: `Created snapshot "${name}" on ${branch.name}`,
    commitMessage: description,
  });

  res.status(201).json({ snapshot: { ...created, name, description, branchId } });
});

router.get('/snapshots/:snapshotId', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const snap = db
    .prepare(
      `SELECT s.*, u.display_name AS created_by_name, b.name AS branch_name
       FROM snapshots s
       JOIN users u ON u.id = s.created_by
       JOIN branches b ON b.id = s.branch_id
       WHERE s.id = ? AND s.project_id = ?`
    )
    .get(req.params.snapshotId, req.project!.id) as
    | {
        id: string;
        branch_id: string;
        branch_name: string;
        name: string;
        description: string;
        is_auto: number;
        created_by_name: string;
        created_at: string;
        tree_json: string;
      }
    | undefined;

  if (!snap) {
    res.status(404).json({ error: 'Snapshot not found.' });
    return;
  }

  const tree = JSON.parse(snap.tree_json) as SnapshotTreeEntry[];
  const hydrated = tree.map((entry) => ({
    ...entry,
    content: entry.blob_hash ? getBlob(entry.blob_hash) : '',
  }));

  const currentFiles = db
    .prepare(
      'SELECT path, is_folder, content FROM files WHERE project_id = ? AND branch_id = ? AND is_deleted = 0'
    )
    .all(req.project!.id, snap.branch_id) as Array<{ path: string; is_folder: number; content: string }>;

  const currentMap = new Map(currentFiles.filter((f) => !f.is_folder).map((f) => [f.path, f.content]));
  const snapMap = new Map(hydrated.filter((f) => !f.is_folder).map((f) => [f.path, f.content]));
  const allPaths = Array.from(new Set([...currentMap.keys(), ...snapMap.keys()])).sort();

  const diffs = allPaths
    .map((p) => {
      const snapContent = snapMap.get(p);
      const currContent = currentMap.get(p);
      if (snapContent === currContent) return null;
      return {
        path: p,
        status: snapContent === undefined ? 'added_since_snapshot' : currContent === undefined ? 'deleted_since_snapshot' : 'modified',
        patch: createTwoFilesPatch(
          p,
          p,
          snapContent ?? '',
          currContent ?? '',
          `Snapshot (${snap.name})`,
          'Current'
        ),
      };
    })
    .filter(Boolean);

  res.json({
    snapshot: {
      id: snap.id,
      branch_id: snap.branch_id,
      branch_name: snap.branch_name,
      name: snap.name,
      description: snap.description,
      is_auto: Boolean(snap.is_auto),
      created_by_name: snap.created_by_name,
      created_at: snap.created_at,
    },
    files: hydrated,
    diffsSinceSnapshot: diffs,
  });
});

router.post('/snapshots/:snapshotId/restore', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const snap = db
    .prepare('SELECT * FROM snapshots WHERE id = ? AND project_id = ?')
    .get(req.params.snapshotId, req.project!.id) as
    | { id: string; branch_id: string; name: string; tree_json: string }
    | undefined;

  if (!snap) {
    res.status(404).json({ error: 'Snapshot not found.' });
    return;
  }

  const tree = JSON.parse(snap.tree_json) as SnapshotTreeEntry[];
  const result = executeNonDestructiveRestore({
    projectId: req.project!.id,
    branchId: snap.branch_id,
    actorId: req.user!.id,
    targetEntries: tree,
    targetLabel: `snapshot "${snap.name}"`,
    restoreMeta: { snapshotId: snap.id },
    commitMessage: `Restored from snapshot ${snap.id}`,
  });

  res.json({ ok: true, ...result });
});

// ─── File & Timeline Activity History ──────────────────────────────────────────

router.get('/files/:fileId/history', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const file = db
    .prepare('SELECT id, path, branch_id FROM files WHERE id = ? AND project_id = ?')
    .get(req.params.fileId, req.project!.id) as { id: string; path: string; branch_id: string } | undefined;

  if (!file) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }

  const events = db
    .prepare(
      `SELECT a.*, u.display_name AS actor_name, u.username AS actor_username, u.avatar_color AS actor_color
       FROM activity_logs a
       JOIN users u ON u.id = a.actor_id
       WHERE a.project_id = ? AND (a.file_id = ? OR a.target_path = ?)
       ORDER BY a.created_at DESC, a.rowid DESC
       LIMIT 150`
    )
    .all(req.project!.id, file.id, file.path);

  res.json({ file, events });
});

router.get('/activity', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const actorId = typeof req.query.actorId === 'string' && req.query.actorId ? req.query.actorId : null;
  const actionType = typeof req.query.actionType === 'string' && req.query.actionType ? req.query.actionType : null;
  const filePath = typeof req.query.filePath === 'string' && req.query.filePath ? req.query.filePath : null;
  const fromDate = typeof req.query.fromDate === 'string' && req.query.fromDate ? req.query.fromDate : null;
  const toDate = typeof req.query.toDate === 'string' && req.query.toDate ? req.query.toDate : null;
  const branchId = typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : null;

  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
  const limit = Math.min(250, Math.max(1, Number.parseInt(String(req.query.limit ?? '50'), 10) || 50));
  const offset = (page - 1) * limit;

  const clauses = ['a.project_id = ?'];
  const params: unknown[] = [req.project!.id];

  if (actorId) {
    clauses.push('a.actor_id = ?');
    params.push(actorId);
  }
  if (actionType) {
    clauses.push('a.action_type = ?');
    params.push(actionType);
  }
  if (filePath) {
    clauses.push('a.target_path LIKE ?');
    params.push(`%${filePath}%`);
  }
  if (branchId) {
    clauses.push('(a.branch_id = ? OR a.branch_id IS NULL)');
    params.push(branchId);
  }
  if (fromDate) {
    clauses.push('a.created_at >= ?');
    params.push(fromDate);
  }
  if (toDate) {
    clauses.push('a.created_at <= ?');
    params.push(toDate.includes('T') ? toDate : `${toDate}T23:59:59.999Z`);
  }

  const whereSql = clauses.join(' AND ');
  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM activity_logs a WHERE ${whereSql}`)
    .get(...params) as { total: number };

  const events = db
    .prepare(
      `SELECT a.id, a.project_id, a.branch_id, a.actor_id, a.action_type, a.target_path, a.summary,
              a.previous_state, a.new_state, a.commit_message, a.file_id, a.yjs_seq, a.metadata_json, a.created_at,
              u.display_name AS actor_name, u.username AS actor_username, u.avatar_color AS actor_color,
              b.name AS branch_name
       FROM activity_logs a
       JOIN users u ON u.id = a.actor_id
       LEFT JOIN branches b ON b.id = a.branch_id
       WHERE ${whereSql}
       ORDER BY a.created_at DESC, a.rowid DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  const totalPages = Math.max(1, Math.ceil(countRow.total / limit));
  res.json({
    events,
    pagination: {
      page,
      limit,
      total: countRow.total,
      totalPages,
      hasMore: page < totalPages,
    },
  });
});

// ─── Project Replay, Historical File State, Comparison & Safe Restore ──────────

router.get('/replay', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const branchId = String(req.query.branchId ?? req.project!.default_branch_id);
  const { frames, snapshots } = reconstructBranchFrames(req.project!.id, branchId);

  const notes = db
    .prepare(
      `SELECT n.id, n.project_id, n.category, n.title, n.content, n.file_path, n.line_number, n.event_id,
              n.author_id, n.created_at, n.updated_at, u.display_name AS author_name, u.avatar_color AS author_color
       FROM notes n
       JOIN users u ON u.id = n.author_id
       WHERE n.project_id = ?
       ORDER BY n.created_at ASC`
    )
    .all(req.project!.id);

  res.json({
    frames,
    notes,
    snapshots: snapshots.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      is_auto: Boolean(s.is_auto),
      created_at: s.created_at,
    })),
  });
});

router.get('/history/file', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const branchId = String(req.query.branchId ?? req.project!.default_branch_id);
  const pathQuery = typeof req.query.path === 'string' ? req.query.path : null;
  const fileIdQuery = typeof req.query.fileId === 'string' ? req.query.fileId : null;
  const atEventId = typeof req.query.atEventId === 'string' ? req.query.atEventId : null;
  const timestamp = typeof req.query.timestamp === 'string' ? req.query.timestamp : null;

  let resolvedPath = pathQuery;
  if (!resolvedPath && fileIdQuery) {
    const fRow = db
      .prepare('SELECT path FROM files WHERE id = ? AND project_id = ?')
      .get(fileIdQuery, req.project!.id) as { path: string } | undefined;
    resolvedPath = fRow?.path ?? null;
  }

  if (!resolvedPath) {
    res.status(400).json({ error: 'Specify either "path" or "fileId" to reconstruct historical file state.' });
    return;
  }

  const { frames } = reconstructBranchFrames(req.project!.id, branchId);
  if (frames.length === 0) {
    res.status(404).json({ error: 'No history recorded on this branch.' });
    return;
  }

  let targetFrame = frames[frames.length - 1];
  if (atEventId) {
    const found = frames.find((f) => f.event.id === atEventId);
    if (!found) {
      res.status(404).json({ error: 'Activity event not found on this branch.' });
      return;
    }
    targetFrame = found;
  } else if (timestamp) {
    const tsMs = new Date(timestamp).getTime();
    const eligible = frames.filter((f) => new Date(f.event.created_at).getTime() <= tsMs);
    if (eligible.length === 0) {
      res.status(404).json({ error: 'No recorded history at or before the requested timestamp.' });
      return;
    }
    targetFrame = eligible[eligible.length - 1];
  }

  const fileAtStep = targetFrame.filesAtStep.find((f) => f.path === resolvedPath);
  // Check if the file was deleted in history before/at this frame
  const fileEventsUpToFrame = frames
    .slice(0, targetFrame.step)
    .filter(
      (f) =>
        f.event.target_path === resolvedPath ||
        ((f.event.action_type === 'file_rename' || f.event.action_type === 'file_move') &&
          f.event.new_state === resolvedPath)
    );
  const lastFileEvent = fileEventsUpToFrame[fileEventsUpToFrame.length - 1]?.event ?? null;

  // Prefer Yjs CRDT sequence reconstruction when available on the last edit event
  let yjsContent: string | null = null;
  if (fileAtStep && lastFileEvent?.file_id && typeof lastFileEvent.yjs_seq === 'number') {
    yjsContent = reconstructFileAtSeq(req.project!.id, branchId, lastFileEvent.file_id, lastFileEvent.yjs_seq);
  }

  const reconstructedContent = yjsContent ?? fileAtStep?.content ?? '';

  res.json({
    path: resolvedPath,
    branchId,
    exists: Boolean(fileAtStep),
    deletedAtStep: !fileAtStep && lastFileEvent?.action_type === 'file_delete',
    content: reconstructedContent,
    language: detectLanguage(resolvedPath),
    reconstructedVia: yjsContent !== null ? 'yjs_updates' : 'activity_replay',
    atStep: targetFrame.step,
    atEvent: targetFrame.event,
    lastFileEvent,
  });
});

router.get('/history/compare', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const branchId = String(req.query.branchId ?? req.project!.default_branch_id);
  const filePath = typeof req.query.path === 'string' ? req.query.path : '';
  const fromEventId = typeof req.query.fromEventId === 'string' ? req.query.fromEventId : '';
  const toEventId = typeof req.query.toEventId === 'string' ? req.query.toEventId : 'current';

  if (!filePath || !fromEventId) {
    res.status(400).json({ error: 'Query parameters "path" and "fromEventId" are required.' });
    return;
  }

  const { frames } = reconstructBranchFrames(req.project!.id, branchId);
  const fromFrame = frames.find((f) => f.event.id === fromEventId);
  if (!fromFrame) {
    res.status(404).json({ error: 'Source event not found on this branch.' });
    return;
  }

  const fromEntry = fromFrame.filesAtStep.find((f) => f.path === filePath);
  const fromContent = fromEntry?.content ?? '';

  let toContent = '';
  let toLabel = 'Current Live Version';
  let toExists = false;

  if (toEventId === 'current') {
    const liveFile = db
      .prepare(
        'SELECT content, is_deleted FROM files WHERE project_id = ? AND branch_id = ? AND path = ? AND is_deleted = 0'
      )
      .get(req.project!.id, branchId, filePath) as { content: string } | undefined;
    toExists = Boolean(liveFile);
    toContent = liveFile?.content ?? '';
  } else {
    const toFrame = frames.find((f) => f.event.id === toEventId);
    if (!toFrame) {
      res.status(404).json({ error: 'Target event not found on this branch.' });
      return;
    }
    const toEntry = toFrame.filesAtStep.find((f) => f.path === filePath);
    toExists = Boolean(toEntry);
    toContent = toEntry?.content ?? '';
    toLabel = `Step ${toFrame.step} (${toFrame.event.actor_name})`;
  }

  const fromLabel = `Step ${fromFrame.step} (${fromFrame.event.actor_name})`;
  const counts = countLineDiff(fromContent, toContent);
  const patch = createTwoFilesPatch(filePath, filePath, fromContent, toContent, fromLabel, toLabel);
  const structured = structuredPatch(filePath, filePath, fromContent, toContent, fromLabel, toLabel);

  res.json({
    path: filePath,
    fromLabel,
    toLabel,
    fromExists: Boolean(fromEntry),
    toExists,
    fromContent,
    toContent,
    addedLines: counts.addedLines,
    removedLines: counts.removedLines,
    patch,
    hunks: structured.hunks,
  });
});

router.get('/replay/preview-restore', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const branchId = String(req.query.branchId ?? req.project!.default_branch_id);
  const snapshotId = typeof req.query.snapshotId === 'string' ? req.query.snapshotId : null;
  const eventId = typeof req.query.eventId === 'string' ? req.query.eventId : null;

  if (!snapshotId && !eventId) {
    res.status(400).json({ error: 'Provide snapshotId or eventId to preview restoration.' });
    return;
  }

  const branch = db
    .prepare('SELECT id, name FROM branches WHERE id = ? AND project_id = ?')
    .get(branchId, req.project!.id) as { id: string; name: string } | undefined;
  if (!branch) {
    res.status(404).json({ error: 'Branch not found.' });
    return;
  }

  if (snapshotId) {
    const snap = db
      .prepare('SELECT * FROM snapshots WHERE id = ? AND project_id = ?')
      .get(snapshotId, req.project!.id) as
      | { id: string; branch_id: string; name: string; created_at: string; tree_json: string }
      | undefined;
    if (!snap) {
      res.status(404).json({ error: 'Snapshot not found.' });
      return;
    }

    const tree = JSON.parse(snap.tree_json) as SnapshotTreeEntry[];
    const targetFiles: HydratedReplayFile[] = tree.map((entry) => ({
      path: entry.path,
      content: entry.blob_hash ? getBlob(entry.blob_hash) : '',
      language: entry.language,
      isFolder: Boolean(entry.is_folder),
    }));

    const preview = computeRestorePreview(req.project!.id, snap.branch_id, targetFiles);
    res.json({
      targetType: 'snapshot',
      targetId: snap.id,
      targetLabel: `snapshot "${snap.name}"`,
      targetTimestamp: snap.created_at,
      branchId: snap.branch_id,
      branchName: branch.name,
      ...preview,
    });
    return;
  }

  const { frames } = reconstructBranchFrames(req.project!.id, branchId);
  const frame = frames.find((f) => f.event.id === eventId);
  if (!frame) {
    res.status(404).json({ error: 'Replay event not found on this branch.' });
    return;
  }

  const preview = computeRestorePreview(req.project!.id, branchId, frame.filesAtStep);
  res.json({
    targetType: 'event',
    targetId: frame.event.id,
    targetLabel: `step #${frame.step} (${frame.event.summary})`,
    targetTimestamp: frame.event.created_at,
    branchId,
    branchName: branch.name,
    ...preview,
  });
});

router.post('/replay/restore', requireAuth, requireProjectRole('editor'), (req: AuthenticatedRequest, res) => {
  const branchId = String(req.body?.branchId ?? req.project!.default_branch_id);
  const snapshotId = typeof req.body?.snapshotId === 'string' ? req.body.snapshotId : null;
  const eventId = typeof req.body?.eventId === 'string' ? req.body.eventId : null;

  if (!snapshotId && !eventId) {
    res.status(400).json({ error: 'Provide snapshotId or eventId to restore.' });
    return;
  }

  if (snapshotId) {
    const snap = db
      .prepare('SELECT * FROM snapshots WHERE id = ? AND project_id = ?')
      .get(snapshotId, req.project!.id) as
      | { id: string; branch_id: string; name: string; tree_json: string }
      | undefined;
    if (!snap) {
      res.status(404).json({ error: 'Snapshot not found.' });
      return;
    }
    const tree = JSON.parse(snap.tree_json) as SnapshotTreeEntry[];
    const result = executeNonDestructiveRestore({
      projectId: req.project!.id,
      branchId: snap.branch_id,
      actorId: req.user!.id,
      targetEntries: tree,
      targetLabel: `snapshot "${snap.name}"`,
      restoreMeta: { snapshotId: snap.id },
      commitMessage: `Restored from snapshot ${snap.id}`,
    });
    res.json({ ok: true, ...result });
    return;
  }

  const { frames } = reconstructBranchFrames(req.project!.id, branchId);
  const frame = frames.find((f) => f.event.id === eventId);
  if (!frame) {
    res.status(404).json({ error: 'Replay event not found on this branch.' });
    return;
  }

  // Build snapshot tree entries for every file & implicit parent folder at that step
  const folderSet = new Set<string>();
  const targetEntries: SnapshotTreeEntry[] = [];

  for (const f of frame.filesAtStep) {
    const parts = f.path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const folderPath = parts.slice(0, i).join('/');
      if (!folderSet.has(folderPath)) {
        folderSet.add(folderPath);
        targetEntries.push({
          id: newId(),
          path: folderPath,
          name: parts[i - 1],
          is_folder: 1,
          language: 'folder',
          version: 1,
          blob_hash: null,
        });
      }
    }
    targetEntries.push({
      id: newId(),
      path: f.path,
      name: parts[parts.length - 1],
      is_folder: 0,
      language: detectLanguage(f.path),
      version: 1,
      blob_hash: db
        .prepare('SELECT hash FROM file_blobs WHERE content = ? LIMIT 1')
        .get(f.content)
        ? (
            db.prepare('SELECT hash FROM file_blobs WHERE content = ? LIMIT 1').get(f.content) as {
              hash: string;
            }
          ).hash
        : (() => {
            // Store blob before creating tree entry
            const snapTemp = createSnapshotBlob(f.content);
            return snapTemp;
          })(),
    });
  }

  const result = executeNonDestructiveRestore({
    projectId: req.project!.id,
    branchId,
    actorId: req.user!.id,
    targetEntries,
    targetLabel: `replay step #${frame.step} ("${frame.event.summary}")`,
    restoreMeta: { restoredFromEventId: frame.event.id, restoredStep: frame.step },
    commitMessage: `Restored workspace to historical step #${frame.step} (${frame.event.id})`,
  });

  res.json({ ok: true, ...result });
});

function createSnapshotBlob(content: string): string {
  return storeBlob(content);
}

export default router;
