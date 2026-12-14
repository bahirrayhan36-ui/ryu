import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ActionType, SnapshotTreeEntry } from './types.ts';

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'ryu.db');
export const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    avatar_color TEXT NOT NULL DEFAULT '#0EA5E9',
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_label TEXT NOT NULL DEFAULT 'Web Browser',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL REFERENCES users(id),
    default_branch_id TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'private',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS project_members (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    added_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    UNIQUE(project_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS project_invitations (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    invited_by TEXT NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    accepted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS branches (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    base_branch_id TEXT,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    UNIQUE(project_id, name)
  );

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    is_folder INTEGER NOT NULL DEFAULT 0,
    content TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT 'plaintext',
    version INTEGER NOT NULL DEFAULT 1,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT,
    deleted_by TEXT,
    updated_by TEXT NOT NULL REFERENCES users(id),
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_files_branch_active ON files(project_id, branch_id, is_deleted);

  CREATE TABLE IF NOT EXISTS file_blobs (
    hash TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS snapshots (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    is_auto INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    tree_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS activity_logs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    branch_id TEXT,
    actor_id TEXT NOT NULL REFERENCES users(id),
    action_type TEXT NOT NULL,
    target_path TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL,
    previous_state TEXT,
    new_state TEXT,
    commit_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_activity_project_time ON activity_logs(project_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    category TEXT NOT NULL DEFAULT 'general',
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    file_path TEXT,
    line_number INTEGER,
    author_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo',
    priority TEXT NOT NULL DEFAULT 'medium',
    assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_by TEXT NOT NULL REFERENCES users(id),
    linked_file_path TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS change_suggestions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    proposed_content TEXT NOT NULL,
    base_content TEXT NOT NULL,
    base_version INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    author_id TEXT NOT NULL REFERENCES users(id),
    reviewer_id TEXT REFERENCES users(id),
    review_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS review_comments (
    id TEXT PRIMARY KEY,
    suggestion_id TEXT NOT NULL REFERENCES change_suggestions(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    line_number INTEGER,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS storage_connections (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    display_label TEXT NOT NULL,
    config_status TEXT NOT NULL DEFAULT 'unconfigured',
    remote_folder TEXT NOT NULL DEFAULT '/Ryu',
    endpoint_url TEXT NOT NULL DEFAULT '',
    encrypted_credentials TEXT NOT NULL DEFAULT '',
    last_sync_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS yjs_documents (
    doc_key TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    file_id TEXT,
    doc_kind TEXT NOT NULL DEFAULT 'file',
    snapshot_blob BLOB,
    last_seq INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS yjs_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_key TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
    file_id TEXT,
    actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    update_blob BLOB NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_yjs_updates_doc ON yjs_updates(doc_key, id ASC);
  CREATE INDEX IF NOT EXISTS idx_activity_actor ON activity_logs(project_id, actor_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_activity_action ON activity_logs(project_id, action_type, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_activity_path ON activity_logs(project_id, target_path, created_at DESC);
`);

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('activity_logs', 'file_id', 'TEXT');
ensureColumn('activity_logs', 'yjs_seq', 'INTEGER');
ensureColumn('activity_logs', 'metadata_json', 'TEXT');
ensureColumn('notes', 'event_id', 'TEXT REFERENCES activity_logs(id) ON DELETE SET NULL');

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_notes_event ON notes(project_id, event_id);
  CREATE INDEX IF NOT EXISTS idx_activity_file_id ON activity_logs(project_id, file_id, created_at ASC);
`);

export function newId(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function storeBlob(content: string): string {
  const hash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  const existing = db.prepare('SELECT hash FROM file_blobs WHERE hash = ?').get(hash);
  if (!existing) {
    db.prepare(
      'INSERT INTO file_blobs (hash, content, byte_size, created_at) VALUES (?, ?, ?, ?)'
    ).run(hash, content, Buffer.byteLength(content, 'utf8'), nowIso());
  }
  return hash;
}

export function getBlob(hash: string): string {
  const row = db.prepare('SELECT content FROM file_blobs WHERE hash = ?').get(hash) as
    | { content: string }
    | undefined;
  return row?.content ?? '';
}

export function recordActivity(params: {
  projectId: string;
  branchId?: string | null;
  actorId: string;
  actionType: ActionType;
  targetPath?: string;
  summary: string;
  previousState?: string | null;
  newState?: string | null;
  commitMessage?: string;
  fileId?: string | null;
  yjsSeq?: number | null;
  metadataJson?: string | null;
  createdAt?: string;
}): string {
  const id = newId();
  const createdAt = params.createdAt ?? nowIso();
  db.prepare(
    `INSERT INTO activity_logs
      (id, project_id, branch_id, actor_id, action_type, target_path, summary, previous_state, new_state, commit_message, file_id, yjs_seq, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.projectId,
    params.branchId ?? null,
    params.actorId,
    params.actionType,
    params.targetPath ?? '',
    params.summary,
    params.previousState ?? null,
    params.newState ?? null,
    params.commitMessage ?? '',
    params.fileId ?? null,
    params.yjsSeq ?? null,
    params.metadataJson ?? null,
    createdAt
  );
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(createdAt, params.projectId);
  return id;
}

export function createSnapshotRecord(params: {
  projectId: string;
  branchId: string;
  name: string;
  description: string;
  isAuto: boolean;
  createdBy: string;
}): { id: string; createdAt: string; fileCount: number } {
  const rows = db
    .prepare(
      `SELECT id, path, name, is_folder, content, language, version
       FROM files
       WHERE project_id = ? AND branch_id = ? AND is_deleted = 0
       ORDER BY path ASC`
    )
    .all(params.projectId, params.branchId) as Array<{
    id: string;
    path: string;
    name: string;
    is_folder: number;
    content: string;
    language: string;
    version: number;
  }>;

  const tree: SnapshotTreeEntry[] = rows.map((row) => ({
    id: row.id,
    path: row.path,
    name: row.name,
    is_folder: row.is_folder,
    language: row.language,
    version: row.version,
    blob_hash: row.is_folder ? null : storeBlob(row.content),
  }));

  const id = newId();
  const createdAt = nowIso();
  db.prepare(
    `INSERT INTO snapshots
      (id, project_id, branch_id, name, description, is_auto, created_by, created_at, tree_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.projectId,
    params.branchId,
    params.name,
    params.description,
    params.isAuto ? 1 : 0,
    params.createdBy,
    createdAt,
    JSON.stringify(tree)
  );

  return { id, createdAt, fileCount: tree.length };
}

export function detectLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.py': 'python',
    '.html': 'html',
    '.htm': 'html',
    '.css': 'css',
    '.scss': 'css',
    '.json': 'json',
    '.md': 'markdown',
    '.markdown': 'markdown',
    '.yml': 'yaml',
    '.yaml': 'yaml',
    '.sql': 'sql',
    '.sh': 'shell',
    '.txt': 'plaintext',
  };
  return map[ext] ?? 'plaintext';
}
