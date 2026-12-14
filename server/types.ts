export type ProjectRole = 'owner' | 'admin' | 'editor' | 'reviewer' | 'viewer';

export type ActionType =
  | 'project_create'
  | 'project_settings'
  | 'file_create'
  | 'folder_create'
  | 'file_edit'
  | 'file_rename'
  | 'file_move'
  | 'file_delete'
  | 'file_recover'
  | 'snapshot_create'
  | 'snapshot_restore'
  | 'branch_create'
  | 'branch_merge'
  | 'note_create'
  | 'task_create'
  | 'task_update'
  | 'review_create'
  | 'review_decision'
  | 'member_invite'
  | 'member_join'
  | 'role_change'
  | 'ownership_transfer'
  | 'storage_connect';

export type NoteCategory =
  | 'general'
  | 'architecture'
  | 'docs'
  | 'instructions'
  | 'bug'
  | 'todo'
  | 'meeting'
  | 'discovery';

export type TaskStatus = 'todo' | 'in_progress' | 'review' | 'done';
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';
export type SuggestionStatus = 'open' | 'approved' | 'rejected' | 'applied';
export type StorageProvider = 'google_drive' | 'dropbox' | 'onedrive' | 'custom_server';

export interface UserRow {
  id: string;
  email: string;
  username: string;
  display_name: string;
  bio: string;
  avatar_color: string;
  password_hash: string;
  created_at: string;
}

export interface PublicUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  bio: string;
  avatarColor: string;
  createdAt: string;
}

export interface ProjectRow {
  id: string;
  name: string;
  description: string;
  owner_id: string;
  default_branch_id: string;
  visibility: 'private' | 'team';
  created_at: string;
  updated_at: string;
}

export interface SnapshotTreeEntry {
  id: string;
  path: string;
  name: string;
  is_folder: number;
  language: string;
  version: number;
  blob_hash: string | null;
}

export interface ActivityLogRow {
  id: string;
  project_id: string;
  branch_id: string | null;
  actor_id: string;
  action_type: string;
  target_path: string;
  summary: string;
  previous_state: string | null;
  new_state: string | null;
  commit_message: string;
  file_id: string | null;
  yjs_seq: number | null;
  metadata_json: string | null;
  created_at: string;
}

