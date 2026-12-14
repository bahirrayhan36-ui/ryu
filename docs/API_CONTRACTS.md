# Ryu Collaboration & Project Replay API Contracts

## WebSocket Interfaces

### 1. Project Presence & Room Events (`/ws`)
Connect with `?token=<sessionToken>` or `ryu_session` HTTP-only cookie.

**Client -> Server**
- `join_project`: `{ projectId, branchId, fileId?, filePath? }`
- `cursor_move`: `{ branchId, fileId, filePath, cursor: { line, ch }, status?: 'editing' | 'viewing' }`
- `presence:activity`: `{ branchId?, fileId?, filePath?, status: 'viewing' | 'editing' | 'idle' }`
- `ping`: `{}`

**Server -> Client**
- `ws:ready`: `{ clientId, user }`
- `presence:update`: `{ members: PresenceEntry[], recentlyDisconnected: DisconnectedPresenceEntry[] }`
  - `PresenceEntry.status`: `'viewing' | 'editing' | 'idle'` (sessions automatically transition to `'idle'` after 60s inactivity without marking as disconnected)
  - `recentlyDisconnected`: ephemeral recent disconnect records for 5m so UI distinguishes disconnected vs idle users
- `file:checkpoint`: `{ projectId, branchId, fileId, version, updatedBy }`
- `tree:changed`: `{ branchId, restored? }`
- `note:updated`, `task:updated`, `suggestion:updated`, `branches:updated`, `members:updated`, `project:updated`, `project:deleted`

### 2. Yjs Binary CRDT Sync & Awareness (`/ws/yjs`)
Connect with `?projectId=<id>&branchId=<id>&fileId=<id>&token=<token>` (or `kind=meta` for branch metadata `Y.Doc`).
- Authentication + RBAC enforced on upgrade and on every incoming `SyncStep2` / `Update` message (`viewer`/`reviewer` cannot mutate).
- Frame encoding follows `y-protocols`:
  - `0` (`MESSAGE_SYNC`): `y-protocols/sync` (`SyncStep1`, `SyncStep2`, `Update`)
  - `1` (`MESSAGE_AWARENESS`): `y-protocols/awareness` ephemeral cursor, selection, name, color, and active file states.
- `Y.Doc` structure:
  - File doc (`file:<projectId>:<branchId>:<fileId>`): `ydoc.getText('content')` (`Y.Text`)
  - Branch metadata doc (`meta:<projectId>:<branchId>`): `filesMeta` (`Y.Map`), `projectMeta` (`Y.Map`), `fileOrder` (`Y.Array`)

---

## REST Endpoints

### Real-Time Collaboration
- `POST /api/projects/:projectId/collab/join` — validates membership and returns WS endpoints + current presence.
- `POST /api/projects/:projectId/collab/leave` — flushes pending file checkpoints and marks recent disconnect.
- `GET /api/projects/:projectId/collab/presence` — returns `onlineMembers` and `recentlyDisconnected`.
- `GET /api/projects/:projectId/branches/:branchId/files/:fileId/yjs` — returns Base64 `stateVectorBase64`, `updateBase64`, `latestSeq`.
- `POST /api/projects/:projectId/branches/:branchId/files/:fileId/yjs/sync` — applies optional `updateBase64` (Editor+), returns missing `diffBase64` relative to `stateVectorBase64`.

### Activity History & Project Replay
- `GET /api/projects/:projectId/activity?page=1&limit=50&actorId=&actionType=&filePath=&branchId=&fromDate=&toDate=`
  - Returns paginated `{ events, pagination: { page, limit, total, totalPages, hasMore } }`.
- `GET /api/projects/:projectId/replay?branchId=...`
  - Returns chronological `frames` (with reconstructed `filesAtStep`, unified `patch`, and `event`), `notes` (with `event_id` association), and `snapshots`.
- `GET /api/projects/:projectId/history/file?branchId=...&path=...&atEventId=...&timestamp=...`
  - Reconstructs exact file content & metadata at an event or timestamp (using `yjs_updates` up to `yjs_seq` when present or replay frames), including deleted files.
- `GET /api/projects/:projectId/history/compare?branchId=...&path=...&fromEventId=...&toEventId=current`
  - Returns line-by-line structured hunks, `addedLines`, `removedLines`, `fromContent`, `toContent`, and unified `patch`.
- `GET /api/projects/:projectId/replay/preview-restore?branchId=...&snapshotId=...&eventId=...`
  - Computes affected files (`added`, `modified`, `deleted`, `unchanged`) and per-file diffs prior to confirmation.
- `POST /api/projects/:projectId/replay/restore` (and `POST /api/projects/:projectId/snapshots/:snapshotId/restore`)
  - Creates a pre-restore safety snapshot, restores target state into SQLite + live `Y.Doc`s, and appends a new `snapshot_restore` activity event without erasing later history.
- `POST /api/projects/:projectId/notes` — supports optional `eventId` to attach chronological notes/explanations directly to an activity event.
