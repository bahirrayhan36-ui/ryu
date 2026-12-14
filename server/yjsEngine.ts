import * as Y from 'yjs';
import { createTwoFilesPatch } from 'diff';
import { createSnapshotRecord, db, nowIso, recordActivity } from './db.ts';

export type DocKind = 'file' | 'meta';

export interface UpdateOrigin {
  source: 'ws' | 'rest' | 'db-load' | 'db-seed' | 'sync-replay';
  actorId?: string | null;
  skipActivity?: boolean;
  socketTag?: string;
}

export interface ManagedYDoc {
  docKey: string;
  projectId: string;
  branchId: string;
  fileId: string | null;
  kind: DocKind;
  ydoc: Y.Doc;
  latestSeq: number;
  lastCompactedSeq: number;
  updatesSinceCompact: number;
  lastSyncedContent: string;
  lastActorId: string | null;
  checkpointTimer: NodeJS.Timeout | null;
  hasPendingCheckpoint: boolean;
}

const activeDocs = new Map<string, ManagedYDoc>();
const externalBroadcastHooks = new Set<(docKey: string, update: Uint8Array, origin: unknown) => void>();
const checkpointHooks = new Set<
  (info: { projectId: string; branchId: string; fileId: string; version: number; updatedBy: string }) => void
>();

const COMPACT_INTERVAL = 50;
const CHECKPOINT_DEBOUNCE_MS = 1200;

export function makeFileDocKey(projectId: string, branchId: string, fileId: string): string {
  return `file:${projectId}:${branchId}:${fileId}`;
}

export function makeMetaDocKey(projectId: string, branchId: string): string {
  return `meta:${projectId}:${branchId}`;
}

export function parseDocKey(docKey: string): {
  kind: DocKind;
  projectId: string;
  branchId: string;
  fileId: string | null;
} | null {
  const parts = docKey.split(':');
  if (parts[0] === 'file' && parts.length === 4 && parts[1] && parts[2] && parts[3]) {
    return { kind: 'file', projectId: parts[1], branchId: parts[2], fileId: parts[3] };
  }
  if (parts[0] === 'meta' && parts.length === 3 && parts[1] && parts[2]) {
    return { kind: 'meta', projectId: parts[1], branchId: parts[2], fileId: null };
  }
  return null;
}

export function onYDocBroadcast(
  cb: (docKey: string, update: Uint8Array, origin: unknown) => void
): () => void {
  externalBroadcastHooks.add(cb);
  return () => externalBroadcastHooks.delete(cb);
}

export function onFileCheckpoint(
  cb: (info: { projectId: string; branchId: string; fileId: string; version: number; updatedBy: string }) => void
): () => void {
  checkpointHooks.add(cb);
  return () => checkpointHooks.delete(cb);
}

function compactSnapshot(managed: ManagedYDoc): void {
  const state = Y.encodeStateAsUpdate(managed.ydoc);
  const ts = nowIso();
  db.prepare(
    `INSERT INTO yjs_documents (doc_key, project_id, branch_id, file_id, doc_kind, snapshot_blob, last_seq, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(doc_key) DO UPDATE SET
       snapshot_blob = excluded.snapshot_blob,
       last_seq = excluded.last_seq,
       updated_at = excluded.updated_at`
  ).run(
    managed.docKey,
    managed.projectId,
    managed.branchId,
    managed.fileId,
    managed.kind,
    Buffer.from(state),
    managed.latestSeq,
    ts
  );
  managed.lastCompactedSeq = managed.latestSeq;
  managed.updatesSinceCompact = 0;
}

function persistIncrementalUpdate(managed: ManagedYDoc, update: Uint8Array, actorId: string | null): number {
  const ts = nowIso();
  const res = db
    .prepare(
      `INSERT INTO yjs_updates (doc_key, project_id, branch_id, file_id, actor_id, update_blob, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      managed.docKey,
      managed.projectId,
      managed.branchId,
      managed.fileId,
      actorId,
      Buffer.from(update),
      ts
    );

  const seq = Number(res.lastInsertRowid);
  managed.latestSeq = seq;
  managed.updatesSinceCompact += 1;

  if (managed.updatesSinceCompact >= COMPACT_INTERVAL) {
    compactSnapshot(managed);
  }
  return seq;
}

export function flushFileCheckpoint(docKey: string): boolean {
  const managed = activeDocs.get(docKey);
  if (!managed || managed.kind !== 'file' || !managed.fileId) return false;

  if (managed.checkpointTimer) {
    clearTimeout(managed.checkpointTimer);
    managed.checkpointTimer = null;
  }

  if (!managed.hasPendingCheckpoint) return false;
  managed.hasPendingCheckpoint = false;

  const currentText = managed.ydoc.getText('content').toString();
  if (currentText === managed.lastSyncedContent) {
    return false;
  }

  const fileRow = db
    .prepare(
      `SELECT id, path, content, version, is_deleted, updated_by
       FROM files
       WHERE id = ? AND project_id = ? AND branch_id = ?`
    )
    .get(managed.fileId, managed.projectId, managed.branchId) as
    | { id: string; path: string; content: string; version: number; is_deleted: number; updated_by: string }
    | undefined;

  if (!fileRow || fileRow.is_deleted) {
    managed.lastSyncedContent = currentText;
    return false;
  }

  const actorId = managed.lastActorId ?? fileRow.updated_by;
  const previousContent = fileRow.content;
  const nextVersion = fileRow.version + 1;
  const ts = nowIso();
  const patch = createTwoFilesPatch(
    fileRow.path,
    fileRow.path,
    previousContent,
    currentText,
    `v${fileRow.version}`,
    `v${nextVersion}`
  );

  const tx = db.transaction(() => {
    db.prepare('UPDATE files SET content = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
      currentText,
      nextVersion,
      actorId,
      ts,
      fileRow.id
    );

    recordActivity({
      projectId: managed.projectId,
      branchId: managed.branchId,
      actorId,
      actionType: 'file_edit',
      targetPath: fileRow.path,
      summary: `Edited ${fileRow.path} (v${nextVersion})`,
      previousState: previousContent,
      newState: currentText,
      commitMessage: patch.slice(0, 600),
      fileId: fileRow.id,
      yjsSeq: managed.latestSeq,
      createdAt: ts,
    });

    if (nextVersion % 10 === 0) {
      createSnapshotRecord({
        projectId: managed.projectId,
        branchId: managed.branchId,
        name: `Auto-checkpoint · ${fileRow.path} v${nextVersion}`,
        description: `Automatic recovery checkpoint after collaborative edits on ${fileRow.path}`,
        isAuto: true,
        createdBy: actorId,
      });
    }
  });

  tx();
  managed.lastSyncedContent = currentText;

  for (const hook of checkpointHooks) {
    try {
      hook({
        projectId: managed.projectId,
        branchId: managed.branchId,
        fileId: fileRow.id,
        version: nextVersion,
        updatedBy: actorId,
      });
    } catch {
      // ignore hook errors
    }
  }

  return true;
}

export function flushAllProjectCheckpoints(projectId?: string): void {
  for (const [docKey, managed] of activeDocs.entries()) {
    if (projectId && managed.projectId !== projectId) continue;
    if (managed.kind === 'file' && managed.hasPendingCheckpoint) {
      flushFileCheckpoint(docKey);
    }
  }
}

export function getOrLoadYDoc(docKey: string): ManagedYDoc | null {
  const existing = activeDocs.get(docKey);
  if (existing) return existing;

  const parsed = parseDocKey(docKey);
  if (!parsed) return null;

  const { kind, projectId, branchId, fileId } = parsed;
  const branchExists = db
    .prepare('SELECT id FROM branches WHERE id = ? AND project_id = ?')
    .get(branchId, projectId);
  if (!branchExists) return null;

  let initialFileRow:
    | { id: string; path: string; content: string; is_deleted: number; is_folder: number; updated_by: string }
    | undefined;
  if (kind === 'file' && fileId) {
    initialFileRow = db
      .prepare(
        `SELECT id, path, content, is_deleted, is_folder, updated_by
         FROM files
         WHERE id = ? AND project_id = ? AND branch_id = ?`
      )
      .get(fileId, projectId, branchId) as typeof initialFileRow;
    if (!initialFileRow || initialFileRow.is_folder) return null;
  }

  const ydoc = new Y.Doc();
  const docRow = db
    .prepare('SELECT snapshot_blob, last_seq FROM yjs_documents WHERE doc_key = ?')
    .get(docKey) as { snapshot_blob: Buffer | null; last_seq: number } | undefined;

  let lastCompactedSeq = 0;
  let latestSeq = 0;

  if (docRow?.snapshot_blob && docRow.snapshot_blob.length > 0) {
    Y.applyUpdate(ydoc, new Uint8Array(docRow.snapshot_blob), { source: 'db-load' } satisfies UpdateOrigin);
    lastCompactedSeq = docRow.last_seq;
    latestSeq = docRow.last_seq;
  }

  const incrementalRows = db
    .prepare('SELECT id, update_blob FROM yjs_updates WHERE doc_key = ? AND id > ? ORDER BY id ASC')
    .all(docKey, lastCompactedSeq) as Array<{ id: number; update_blob: Buffer }>;

  for (const row of incrementalRows) {
    Y.applyUpdate(ydoc, new Uint8Array(row.update_blob), { source: 'db-load' } satisfies UpdateOrigin);
    latestSeq = row.id;
  }

  // Also check if there were updates even without yjs_documents row
  if (!docRow && incrementalRows.length === 0) {
    const anyExisting = db
      .prepare('SELECT id, update_blob FROM yjs_updates WHERE doc_key = ? ORDER BY id ASC')
      .all(docKey) as Array<{ id: number; update_blob: Buffer }>;
    for (const row of anyExisting) {
      Y.applyUpdate(ydoc, new Uint8Array(row.update_blob), { source: 'db-load' } satisfies UpdateOrigin);
      latestSeq = row.id;
    }
  }

  const managed: ManagedYDoc = {
    docKey,
    projectId,
    branchId,
    fileId,
    kind,
    ydoc,
    latestSeq,
    lastCompactedSeq,
    updatesSinceCompact: incrementalRows.length,
    lastSyncedContent: '',
    lastActorId: null,
    checkpointTimer: null,
    hasPendingCheckpoint: false,
  };

  // Seed brand-new Y.Doc from current SQLite state if no updates existed yet
  if (latestSeq === 0 && !docRow) {
    if (kind === 'file' && initialFileRow) {
      ydoc.transact(
        () => {
          const ytext = ydoc.getText('content');
          if (initialFileRow.content) {
            ytext.insert(0, initialFileRow.content);
          }
        },
        { source: 'db-seed' } satisfies UpdateOrigin
      );
      const seedBlob = Y.encodeStateAsUpdate(ydoc);
      persistIncrementalUpdate(managed, seedBlob, initialFileRow.updated_by);
      compactSnapshot(managed);
    } else if (kind === 'meta') {
      const proj = db
        .prepare('SELECT name, description, visibility, updated_at, owner_id FROM projects WHERE id = ?')
        .get(projectId) as
        | { name: string; description: string; visibility: string; updated_at: string; owner_id: string }
        | undefined;
      const activeFiles = db
        .prepare(
          `SELECT id, path, name, is_folder, language, is_deleted, updated_at, updated_by
           FROM files
           WHERE project_id = ? AND branch_id = ? AND is_deleted = 0
           ORDER BY path ASC`
        )
        .all(projectId, branchId) as Array<{
        id: string;
        path: string;
        name: string;
        is_folder: number;
        language: string;
        is_deleted: number;
        updated_at: string;
        updated_by: string;
      }>;

      ydoc.transact(
        () => {
          const filesMeta = ydoc.getMap<Record<string, unknown>>('filesMeta');
          const projectMeta = ydoc.getMap<unknown>('projectMeta');
          const fileOrder = ydoc.getArray<string>('fileOrder');
          if (proj) {
            projectMeta.set('name', proj.name);
            projectMeta.set('description', proj.description);
            projectMeta.set('visibility', proj.visibility);
            projectMeta.set('branchId', branchId);
            projectMeta.set('updatedAt', proj.updated_at);
          }
          for (const f of activeFiles) {
            filesMeta.set(f.id, {
              id: f.id,
              path: f.path,
              name: f.name,
              isFolder: Boolean(f.is_folder),
              language: f.language,
              updatedAt: f.updated_at,
              updatedBy: f.updated_by,
            });
            fileOrder.push([f.path]);
          }
        },
        { source: 'db-seed' } satisfies UpdateOrigin
      );
      const seedBlob = Y.encodeStateAsUpdate(ydoc);
      persistIncrementalUpdate(managed, seedBlob, proj?.owner_id ?? null);
      compactSnapshot(managed);
    }
  }

  if (kind === 'file') {
    managed.lastSyncedContent = initialFileRow ? initialFileRow.content : ydoc.getText('content').toString();
    // If files table drifted slightly ahead of older snapshot/updates? Keep Yjs authoritative unless file was restored.
    managed.lastSyncedContent = ydoc.getText('content').toString();
  }

  ydoc.on('update', (update: Uint8Array, origin: unknown) => {
    const typedOrigin = (origin && typeof origin === 'object' ? (origin as UpdateOrigin) : null) ?? null;
    if (
      typedOrigin &&
      (typedOrigin.source === 'db-load' ||
        typedOrigin.source === 'db-seed' ||
        typedOrigin.source === 'sync-replay')
    ) {
      return;
    }

    const actorId = typedOrigin?.actorId ?? null;
    persistIncrementalUpdate(managed, update, actorId);

    if (managed.kind === 'file' && !typedOrigin?.skipActivity) {
      if (actorId) managed.lastActorId = actorId;
      managed.hasPendingCheckpoint = true;
      if (managed.checkpointTimer) clearTimeout(managed.checkpointTimer);
      managed.checkpointTimer = setTimeout(() => {
        flushFileCheckpoint(docKey);
      }, CHECKPOINT_DEBOUNCE_MS);
    }

    for (const hook of externalBroadcastHooks) {
      try {
        hook(docKey, update, origin);
      } catch {
        // ignore broadcast hook errors
      }
    }
  });

  activeDocs.set(docKey, managed);
  return managed;
}

export function applyIncomingYjsUpdate(
  docKey: string,
  update: Uint8Array,
  actorId: string,
  socketTag?: string
): { seq: number; applied: boolean } {
  const managed = getOrLoadYDoc(docKey);
  if (!managed) {
    throw new Error('Collaborative document not found');
  }

  const prevSeq = managed.latestSeq;
  Y.applyUpdate(managed.ydoc, update, {
    source: 'ws',
    actorId,
    socketTag,
  } satisfies UpdateOrigin);

  return {
    seq: managed.latestSeq,
    applied: managed.latestSeq !== prevSeq,
  };
}

/**
 * Applies a full string replacement (from REST PUT, suggestion apply, or snapshot restore)
 * into the live Y.Doc via minimal prefix/suffix diff so concurrent collaborators keep smooth CRDT positions
 * and receive the update immediately over WebSocket.
 */
export function applyExternalContentToYDoc(
  projectId: string,
  branchId: string,
  fileId: string,
  nextContent: string,
  actorId: string,
  options: { skipActivity?: boolean } = { skipActivity: true }
): number | null {
  const docKey = makeFileDocKey(projectId, branchId, fileId);
  const managed = getOrLoadYDoc(docKey);
  if (!managed) return null;

  // Clear pending debounced activity if REST just committed an authoritative change
  if (options.skipActivity) {
    if (managed.checkpointTimer) {
      clearTimeout(managed.checkpointTimer);
      managed.checkpointTimer = null;
    }
    managed.hasPendingCheckpoint = false;
  }

  const ytext = managed.ydoc.getText('content');
  const current = ytext.toString();
  if (current === nextContent) {
    managed.lastSyncedContent = nextContent;
    return managed.latestSeq;
  }

  // Minimal common prefix / suffix diff
  let prefix = 0;
  const minLen = Math.min(current.length, nextContent.length);
  while (prefix < minLen && current.charCodeAt(prefix) === nextContent.charCodeAt(prefix)) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    current.charCodeAt(current.length - 1 - suffix) ===
      nextContent.charCodeAt(nextContent.length - 1 - suffix)
  ) {
    suffix++;
  }

  const deleteCount = current.length - prefix - suffix;
  const insertText = nextContent.slice(prefix, nextContent.length - suffix);

  managed.ydoc.transact(
    () => {
      if (deleteCount > 0) ytext.delete(prefix, deleteCount);
      if (insertText.length > 0) ytext.insert(prefix, insertText);
    },
    {
      source: 'rest',
      actorId,
      skipActivity: options.skipActivity ?? true,
    } satisfies UpdateOrigin
  );

  if (options.skipActivity) {
    managed.lastSyncedContent = nextContent;
  }

  return managed.latestSeq;
}

export function syncMetaDocFileEvent(
  projectId: string,
  branchId: string,
  actorId: string,
  action: 'upsert' | 'delete',
  fileInfo: {
    id: string;
    path: string;
    name?: string;
    isFolder?: boolean;
    language?: string;
    oldPath?: string;
  }
): void {
  const docKey = makeMetaDocKey(projectId, branchId);
  const managed = getOrLoadYDoc(docKey);
  if (!managed) return;

  managed.ydoc.transact(
    () => {
      const filesMeta = managed.ydoc.getMap<Record<string, unknown>>('filesMeta');
      const fileOrder = managed.ydoc.getArray<string>('fileOrder');
      const currentOrder = fileOrder.toArray();

      if (action === 'delete') {
        filesMeta.delete(fileInfo.id);
        const idx = currentOrder.indexOf(fileInfo.path);
        if (idx >= 0) fileOrder.delete(idx, 1);
      } else {
        filesMeta.set(fileInfo.id, {
          id: fileInfo.id,
          path: fileInfo.path,
          name: fileInfo.name ?? fileInfo.path.split('/').pop() ?? fileInfo.path,
          isFolder: Boolean(fileInfo.isFolder),
          language: fileInfo.language ?? 'plaintext',
          updatedAt: nowIso(),
          updatedBy: actorId,
        });
        if (fileInfo.oldPath && fileInfo.oldPath !== fileInfo.path) {
          const oldIdx = currentOrder.indexOf(fileInfo.oldPath);
          if (oldIdx >= 0) fileOrder.delete(oldIdx, 1);
        }
        if (!fileOrder.toArray().includes(fileInfo.path)) {
          fileOrder.push([fileInfo.path]);
        }
      }
    },
    { source: 'rest', actorId, skipActivity: true } satisfies UpdateOrigin
  );
}

/**
 * Reconstructs exact text state of a file from append-only Yjs binary updates up to targetSeq.
 */
export function reconstructFileAtSeq(
  projectId: string,
  branchId: string,
  fileId: string,
  targetSeq: number
): string | null {
  const docKey = makeFileDocKey(projectId, branchId, fileId);
  const rows = db
    .prepare('SELECT update_blob FROM yjs_updates WHERE doc_key = ? AND id <= ? ORDER BY id ASC')
    .all(docKey, targetSeq) as Array<{ update_blob: Buffer }>;

  if (rows.length === 0) return null;

  const tempDoc = new Y.Doc();
  for (const row of rows) {
    Y.applyUpdate(tempDoc, new Uint8Array(row.update_blob), { source: 'sync-replay' });
  }
  const text = tempDoc.getText('content').toString();
  tempDoc.destroy();
  return text;
}

export function getActiveDocText(projectId: string, branchId: string, fileId: string): string | null {
  const docKey = makeFileDocKey(projectId, branchId, fileId);
  const managed = activeDocs.get(docKey);
  if (!managed) return null;
  return managed.ydoc.getText('content').toString();
}

export function getLatestYjsSeq(projectId: string, branchId: string, fileId: string): number {
  const docKey = makeFileDocKey(projectId, branchId, fileId);
  const managed = activeDocs.get(docKey);
  if (managed) return managed.latestSeq;
  const row = db
    .prepare('SELECT MAX(id) AS max_seq FROM yjs_updates WHERE doc_key = ?')
    .get(docKey) as { max_seq: number | null } | undefined;
  return row?.max_seq ?? 0;
}

/**
 * Flushes (if requested) and clears in-memory Yjs documents to emulate cold server restart recovery.
 */
export function resetYjsInMemoryCache(options: { flushPending?: boolean } = { flushPending: true }): void {
  for (const [docKey, managed] of activeDocs.entries()) {
    if (options.flushPending && managed.hasPendingCheckpoint) {
      flushFileCheckpoint(docKey);
    }
    if (managed.checkpointTimer) {
      clearTimeout(managed.checkpointTimer);
      managed.checkpointTimer = null;
    }
    managed.ydoc.destroy();
  }
  activeDocs.clear();
}
