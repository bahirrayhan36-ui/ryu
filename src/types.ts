export type ProjectRole = 'owner' | 'admin' | 'editor' | 'reviewer' | 'viewer';

export interface User {
  id: string;
  email: string;
  username: string;
  displayName: string;
  bio: string;
  avatarColor: string;
  createdAt: string;
}

export interface PendingInvitation {
  id: string;
  project_id: string;
  project_name: string;
  role: ProjectRole;
  token: string;
  invited_by_name: string;
  created_at: string;
}

export interface SessionItem {
  idPrefix: string;
  deviceLabel: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  isCurrent: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  owner_id: string;
  default_branch_id: string;
  visibility: 'private' | 'team';
  created_at: string;
  updated_at: string;
  my_role: ProjectRole;
  owner_name: string;
  owner_username: string;
  member_count: number;
  file_count: number;
  branch_count: number;
}

export interface Branch {
  id: string;
  project_id: string;
  name: string;
  base_branch_id: string | null;
  created_by: string;
  created_by_name?: string;
  created_at: string;
  is_default: number;
}

export interface ProjectMember {
  id: string;
  user_id: string;
  email: string;
  username: string;
  display_name: string;
  avatar_color: string;
  bio: string;
  role: ProjectRole;
  created_at: string;
}

export interface ProjectInvitation {
  id: string;
  email: string;
  role: ProjectRole;
  token: string;
  invited_by_name: string;
  created_at: string;
}

export type PresenceStatus = 'viewing' | 'editing' | 'idle' | 'disconnected';

export interface OnlinePresence {
  clientId: string;
  user: User;
  role: ProjectRole;
  projectId: string;
  branchId: string;
  activeFileId: string | null;
  activeFilePath: string | null;
  cursor: { line: number; ch: number } | null;
  status?: PresenceStatus;
  deviceLabel: string;
  connectedAt: string;
  lastActiveAt?: string;
}

export interface DisconnectedPresence {
  user: User;
  role: ProjectRole;
  projectId: string;
  lastFilePath: string | null;
  disconnectedAt: string;
}

export interface FileItem {
  id: string;
  project_id: string;
  branch_id: string;
  path: string;
  name: string;
  is_folder: number;
  content: string;
  language: string;
  version: number;
  is_deleted: number;
  deleted_at: string | null;
  updated_by: string;
  updated_by_name?: string;
  updated_by_color?: string;
  updated_at: string;
  created_at: string;
}

export interface ConflictPayload {
  conflict: true;
  fileId: string;
  path: string;
  serverVersion: number;
  serverContent: string;
  serverUpdatedBy: string;
  clientContent: string;
  baseVersion: number;
  autoMergedContent: string | null;
  hasOverlappingConflicts: boolean;
}

export interface SnapshotSummary {
  id: string;
  project_id: string;
  branch_id: string;
  branch_name: string;
  name: string;
  description: string;
  is_auto: boolean;
  created_by: string;
  created_by_name: string;
  created_at: string;
  fileCount: number;
}

export interface ActivityEvent {
  id: string;
  project_id: string;
  branch_id: string | null;
  branch_name?: string | null;
  actor_id: string;
  actor_name: string;
  actor_username: string;
  actor_color: string;
  action_type: string;
  target_path: string;
  summary: string;
  previous_state: string | null;
  new_state: string | null;
  commit_message: string;
  file_id?: string | null;
  yjs_seq?: number | null;
  metadata_json?: string | null;
  created_at: string;
}

export interface ActivityPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

export interface ReplayFrame {
  step: number;
  event: ActivityEvent;
  patch: string;
  filesAtStep: Array<{ path: string; content: string; language?: string }>;
}

export interface ReplaySnapshotMarker {
  id: string;
  name: string;
  description: string;
  is_auto: boolean;
  created_at: string;
}

export interface ReplayCompareResponse {
  path: string;
  fromLabel: string;
  toLabel: string;
  fromExists: boolean;
  toExists: boolean;
  fromContent: string;
  toContent: string;
  addedLines: number;
  removedLines: number;
  patch: string;
}

export interface RestorePreviewChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  currentContent: string;
  restoredContent: string;
  addedLines: number;
  removedLines: number;
  patch: string;
}

export interface RestorePreviewResponse {
  targetType: 'snapshot' | 'event';
  targetId: string;
  targetLabel: string;
  targetTimestamp: string;
  branchId: string;
  branchName: string;
  summary: {
    added: number;
    modified: number;
    deleted: number;
    unchanged: number;
  };
  changes: RestorePreviewChange[];
}

export interface NoteItem {
  id: string;
  project_id: string;
  category: string;
  title: string;
  content: string;
  file_path: string | null;
  line_number: number | null;
  event_id?: string | null;
  author_id: string;
  author_name: string;
  author_color: string;
  created_at: string;
  updated_at: string;
}

export interface TaskItem {
  id: string;
  project_id: string;
  title: string;
  description: string;
  status: 'todo' | 'in_progress' | 'review' | 'done';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_color: string | null;
  created_by: string;
  created_by_name: string;
  linked_file_path: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReviewComment {
  id: string;
  suggestion_id: string;
  author_id: string;
  author_name: string;
  author_color: string;
  body: string;
  line_number: number | null;
  created_at: string;
}

export interface SuggestionItem {
  id: string;
  project_id: string;
  branch_id: string;
  file_id: string;
  file_path: string;
  title: string;
  description: string;
  proposed_content: string;
  base_content: string;
  base_version: number;
  status: 'open' | 'approved' | 'rejected' | 'applied';
  author_id: string;
  author_name: string;
  author_color: string;
  reviewer_name: string | null;
  review_note: string;
  patch: string;
  comments: ReviewComment[];
  created_at: string;
  updated_at: string;
}

export interface StorageProviderCatalog {
  provider: 'google_drive' | 'dropbox' | 'onedrive' | 'custom_server';
  name: string;
  authType: 'oauth2' | 'webdav_http';
  configured: boolean;
  missingEnvVars: string[];
  description: string;
}

export interface StorageConnection {
  id: string;
  provider: string;
  display_label: string;
  config_status: string;
  remote_folder: string;
  endpoint_url: string;
  last_sync_at: string | null;
  created_at: string;
}
