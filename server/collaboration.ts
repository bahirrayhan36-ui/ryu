import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { SESSION_COOKIE_NAME, validateSessionToken } from './auth.ts';
import { getMemberRole, ROLE_RANK } from './permissions.ts';
import {
  flushFileCheckpoint,
  getOrLoadYDoc,
  makeFileDocKey,
  makeMetaDocKey,
  onFileCheckpoint,
  onYDocBroadcast,
  type UpdateOrigin,
} from './yjsEngine.ts';
import type { PublicUser, ProjectRole } from './types.ts';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MAX_BINARY_FRAME_BYTES = 1024 * 1024; // 1 MB safety cap
const IDLE_THRESHOLD_MS = 60_000; // 60s inactivity -> idle
const DISCONNECT_RETENTION_MS = 5 * 60_000; // 5m recent disconnect window

export type PresenceStatus = 'viewing' | 'editing' | 'idle' | 'disconnected';

export interface PresenceEntry {
  clientId: string;
  user: PublicUser;
  role: ProjectRole;
  projectId: string;
  branchId: string;
  activeFileId: string | null;
  activeFilePath: string | null;
  cursor: { line: number; ch: number } | null;
  status: PresenceStatus;
  deviceLabel: string;
  connectedAt: string;
  lastActiveAt: string;
}

export interface DisconnectedPresenceEntry {
  user: PublicUser;
  role: ProjectRole;
  projectId: string;
  lastFilePath: string | null;
  disconnectedAt: string;
}

interface ClientSession {
  clientId: string;
  ws: WebSocket;
  user: PublicUser;
  projectId: string | null;
  branchId: string | null;
  role: ProjectRole | null;
  activeFileId: string | null;
  activeFilePath: string | null;
  cursor: { line: number; ch: number } | null;
  status: 'viewing' | 'editing' | 'idle';
  deviceLabel: string;
  connectedAt: string;
  lastActiveMs: number;
  msgWindowStart: number;
  msgCount: number;
}

interface YjsSocketCtx {
  socketTag: string;
  ws: WebSocket;
  docKey: string;
  projectId: string;
  branchId: string;
  fileId: string | null;
  user: PublicUser;
  role: ProjectRole;
  controlledClientIds: Set<number>;
  msgWindowStart: number;
  msgCount: number;
}

interface AwarenessRoom {
  awareness: awarenessProtocol.Awareness;
  sockets: Set<YjsSocketCtx>;
}

const clients = new Map<WebSocket, ClientSession>();
const awarenessRooms = new Map<string, AwarenessRoom>();
// Key: `${projectId}:${userId}` -> recent disconnect record
const recentDisconnects = new Map<string, { entry: DisconnectedPresenceEntry; expiresAt: number }>();

let hooksInitialized = false;

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const map: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    map[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return map;
}

function getOrCreateAwarenessRoom(docKey: string): AwarenessRoom | null {
  const existing = awarenessRooms.get(docKey);
  if (existing) return existing;

  const managed = getOrLoadYDoc(docKey);
  if (!managed) return null;

  const awareness = new awarenessProtocol.Awareness(managed.ydoc);
  const room: AwarenessRoom = { awareness, sockets: new Set() };

  awareness.on(
    'update',
    (
      { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown
    ) => {
      const changedClients = added.concat(updated, removed);
      if (changedClients.length === 0) return;

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients)
      );
      const payload = encoding.toUint8Array(encoder);

      const senderSocketTag = typeof origin === 'string' ? origin : null;
      for (const ctx of room.sockets) {
        if (ctx.socketTag !== senderSocketTag && ctx.ws.readyState === WebSocket.OPEN) {
          ctx.ws.send(payload);
        }
      }
    }
  );

  awarenessRooms.set(docKey, room);
  return room;
}

export function getOnlineMembers(projectId: string): PresenceEntry[] {
  const result: PresenceEntry[] = [];
  for (const c of clients.values()) {
    if (c.projectId === projectId && c.ws.readyState === WebSocket.OPEN && c.role) {
      result.push({
        clientId: c.clientId,
        user: c.user,
        role: c.role,
        projectId: c.projectId,
        branchId: c.branchId ?? '',
        activeFileId: c.activeFileId,
        activeFilePath: c.activeFilePath,
        cursor: c.cursor,
        status: c.status,
        deviceLabel: c.deviceLabel,
        connectedAt: c.connectedAt,
        lastActiveAt: new Date(c.lastActiveMs).toISOString(),
      });
    }
  }
  return result;
}

export function getRecentlyDisconnectedMembers(projectId: string): DisconnectedPresenceEntry[] {
  const now = Date.now();
  const onlineUserIds = new Set(getOnlineMembers(projectId).map((m) => m.user.id));
  const result: DisconnectedPresenceEntry[] = [];

  for (const [key, rec] of recentDisconnects.entries()) {
    if (rec.expiresAt <= now) {
      recentDisconnects.delete(key);
      continue;
    }
    if (rec.entry.projectId === projectId && !onlineUserIds.has(rec.entry.user.id)) {
      result.push(rec.entry);
    }
  }
  return result;
}

export function markUserDisconnected(
  projectId: string,
  user: PublicUser,
  role: ProjectRole,
  lastFilePath: string | null = null
): void {
  const hasOtherOnline = getOnlineMembers(projectId).some((m) => m.user.id === user.id);
  if (hasOtherOnline) return;

  recentDisconnects.set(`${projectId}:${user.id}`, {
    entry: {
      user,
      role,
      projectId,
      lastFilePath,
      disconnectedAt: new Date().toISOString(),
    },
    expiresAt: Date.now() + DISCONNECT_RETENTION_MS,
  });
  broadcastPresence(projectId);
}

export function clearUserDisconnected(projectId: string, userId: string): void {
  recentDisconnects.delete(`${projectId}:${userId}`);
}

export function broadcastToProject(
  projectId: string,
  event: string,
  payload: unknown,
  excludeWs?: WebSocket
): void {
  const msg = JSON.stringify({ event, payload });
  for (const c of clients.values()) {
    if (c.projectId === projectId && c.ws !== excludeWs && c.ws.readyState === WebSocket.OPEN) {
      c.ws.send(msg);
    }
  }
}

export function broadcastPresence(projectId: string): void {
  broadcastToProject(projectId, 'presence:update', {
    members: getOnlineMembers(projectId),
    recentlyDisconnected: getRecentlyDisconnectedMembers(projectId),
  });
}

function checkRateLimit(counter: { msgWindowStart: number; msgCount: number }, maxPerSec: number): boolean {
  const now = Date.now();
  if (now - counter.msgWindowStart >= 1000) {
    counter.msgWindowStart = now;
    counter.msgCount = 1;
    return true;
  }
  counter.msgCount += 1;
  return counter.msgCount <= maxPerSec;
}

export function initCollaborationServer(server: HttpServer): WebSocketServer {
  const projectWss = new WebSocketServer({ noServer: true });
  const yjsWss = new WebSocketServer({ noServer: true, maxPayload: MAX_BINARY_FRAME_BYTES });

  if (!hooksInitialized) {
    hooksInitialized = true;

    onYDocBroadcast((docKey, update, origin) => {
      const room = awarenessRooms.get(docKey);
      if (!room || room.sockets.size === 0) return;

      const typedOrigin =
        origin && typeof origin === 'object' ? (origin as UpdateOrigin) : undefined;
      const senderTag = typedOrigin?.socketTag;

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const payload = encoding.toUint8Array(encoder);

      for (const ctx of room.sockets) {
        if (ctx.socketTag !== senderTag && ctx.ws.readyState === WebSocket.OPEN) {
          ctx.ws.send(payload);
        }
      }
    });

    onFileCheckpoint(({ projectId, branchId, fileId, version, updatedBy }) => {
      broadcastToProject(projectId, 'file:checkpoint', {
        projectId,
        branchId,
        fileId,
        version,
        updatedBy,
      });
    });

    // Periodically transition inactive sessions to 'idle' without falsely marking them disconnected
    const idleSweep = setInterval(() => {
      const now = Date.now();
      const changedProjects = new Set<string>();
      for (const session of clients.values()) {
        if (
          session.projectId &&
          session.status !== 'idle' &&
          now - session.lastActiveMs > IDLE_THRESHOLD_MS
        ) {
          session.status = 'idle';
          changedProjects.add(session.projectId);
        }
      }
      for (const pid of changedProjects) {
        broadcastPresence(pid);
      }
    }, 15_000);
    idleSweep.unref();
  }

  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/ws') {
        projectWss.handleUpgrade(req, socket, head, (ws) => {
          projectWss.emit('connection', ws, req);
        });
      } else if (url.pathname === '/ws/yjs') {
        yjsWss.handleUpgrade(req, socket, head, (ws) => {
          yjsWss.emit('connection', ws, req);
        });
      } else {
        socket.destroy();
      }
    } catch {
      socket.destroy();
    }
  });

  // ─── Project Room Presence & Metadata Events (/ws) ──────────────────────────
  projectWss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/ws', 'http://localhost');
    const queryToken = url.searchParams.get('token');
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = queryToken || cookies[SESSION_COOKIE_NAME] || null;

    if (!token) {
      ws.close(4001, 'Authentication required');
      return;
    }

    const validated = validateSessionToken(token);
    if (!validated) {
      ws.close(4001, 'Invalid session');
      return;
    }

    const clientId = `${validated.user.id}-${Math.random().toString(36).slice(2, 9)}`;
    const now = Date.now();
    const session: ClientSession = {
      clientId,
      ws,
      user: validated.user,
      projectId: null,
      branchId: null,
      role: null,
      activeFileId: null,
      activeFilePath: null,
      cursor: null,
      status: 'viewing',
      deviceLabel: (req.headers['user-agent'] ?? 'Browser').slice(0, 60),
      connectedAt: new Date(now).toISOString(),
      lastActiveMs: now,
      msgWindowStart: now,
      msgCount: 0,
    };
    clients.set(ws, session);

    ws.send(JSON.stringify({ event: 'ws:ready', payload: { clientId, user: validated.user } }));

    ws.on('message', (raw) => {
      try {
        if (!checkRateLimit(session, 60)) return;
        const parsed = JSON.parse(raw.toString()) as { event?: string; payload?: Record<string, unknown> };
        const event = parsed.event;
        const payload = parsed.payload ?? {};

        if (event === 'join_project') {
          const prevProject = session.projectId;
          const projectId = String(payload.projectId ?? '');
          const branchId = String(payload.branchId ?? '');
          if (!projectId) return;

          const role = getMemberRole(projectId, session.user.id);
          if (!role) {
            ws.send(JSON.stringify({ event: 'ws:error', payload: { message: 'Access denied to project' } }));
            return;
          }

          session.projectId = projectId;
          session.branchId = branchId;
          session.role = role;
          session.activeFileId = typeof payload.fileId === 'string' ? payload.fileId : null;
          session.activeFilePath = typeof payload.filePath === 'string' ? payload.filePath : null;
          session.status = session.activeFileId ? 'editing' : 'viewing';
          session.lastActiveMs = Date.now();

          clearUserDisconnected(projectId, session.user.id);

          if (prevProject && prevProject !== projectId) {
            broadcastPresence(prevProject);
          }
          broadcastPresence(projectId);
          return;
        }

        if (!session.projectId || !session.role) return;

        if (event === 'cursor_move' || event === 'presence:activity') {
          session.lastActiveMs = Date.now();
          session.branchId = typeof payload.branchId === 'string' ? payload.branchId : session.branchId;
          session.activeFileId =
            payload.fileId === null
              ? null
              : typeof payload.fileId === 'string'
                ? payload.fileId
                : session.activeFileId;
          session.activeFilePath =
            payload.filePath === null
              ? null
              : typeof payload.filePath === 'string'
                ? payload.filePath
                : session.activeFilePath;

          const explicitStatus = payload.status;
          if (explicitStatus === 'editing' || explicitStatus === 'viewing' || explicitStatus === 'idle') {
            session.status = explicitStatus;
          } else {
            session.status = session.activeFileId && ROLE_RANK[session.role] >= ROLE_RANK.editor ? 'editing' : 'viewing';
          }

          const cursorObj = payload.cursor as { line?: unknown; ch?: unknown } | null | undefined;
          if (cursorObj !== undefined) {
            session.cursor =
              cursorObj && typeof cursorObj.line === 'number' && typeof cursorObj.ch === 'number'
                ? { line: cursorObj.line, ch: cursorObj.ch }
                : null;
          }
          broadcastPresence(session.projectId);
          return;
        }

        if (event === 'ping') {
          if (session.status === 'idle') {
            // Heartbeat keeps socket alive without erroneously marking idle users as actively typing
            ws.send(JSON.stringify({ event: 'pong', payload: { ts: Date.now() } }));
            return;
          }
          ws.send(JSON.stringify({ event: 'pong', payload: { ts: Date.now() } }));
        }
      } catch {
        // Ignore malformed frames
      }
    });

    ws.on('close', () => {
      const prevProject = session.projectId;
      const prevRole = session.role;
      const prevFilePath = session.activeFilePath;
      clients.delete(ws);
      if (prevProject && prevRole) {
        markUserDisconnected(prevProject, session.user, prevRole, prevFilePath);
      }
    });
  });

  // ─── Yjs Binary CRDT Sync & Awareness (/ws/yjs) ────────────────────────────
  yjsWss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/ws/yjs', 'http://localhost');
    const queryToken = url.searchParams.get('token');
    const cookies = parseCookieHeader(req.headers.cookie);
    const token = queryToken || cookies[SESSION_COOKIE_NAME] || null;

    if (!token) {
      ws.close(4001, 'Authentication required');
      return;
    }

    const validated = validateSessionToken(token);
    if (!validated) {
      ws.close(4001, 'Invalid session');
      return;
    }

    const projectId = url.searchParams.get('projectId') ?? '';
    const branchId = url.searchParams.get('branchId') ?? '';
    const fileId = url.searchParams.get('fileId') ?? '';
    const kind = url.searchParams.get('kind') === 'meta' ? 'meta' : 'file';

    if (!projectId || !branchId || (kind === 'file' && !fileId)) {
      ws.close(4000, 'Missing projectId, branchId, or fileId');
      return;
    }

    const role = getMemberRole(projectId, validated.user.id);
    if (!role) {
      ws.close(4003, 'Access denied to project');
      return;
    }

    const docKey =
      kind === 'meta'
        ? makeMetaDocKey(projectId, branchId)
        : makeFileDocKey(projectId, branchId, fileId);

    const managed = getOrLoadYDoc(docKey);
    const room = getOrCreateAwarenessRoom(docKey);
    if (!managed || !room) {
      ws.close(4004, 'Collaborative document not found');
      return;
    }

    const now = Date.now();
    const ctx: YjsSocketCtx = {
      socketTag: `${validated.user.id}-${Math.random().toString(36).slice(2, 10)}`,
      ws,
      docKey,
      projectId,
      branchId,
      fileId: kind === 'file' ? fileId : null,
      user: validated.user,
      role,
      controlledClientIds: new Set<number>(),
      msgWindowStart: now,
      msgCount: 0,
    };

    room.sockets.add(ctx);
    clearUserDisconnected(projectId, validated.user.id);

    // Send initial SyncStep1
    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, managed.ydoc);
    ws.send(encoding.toUint8Array(syncEncoder));

    // Send existing Awareness states if present
    const awarenessStates = room.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awEncoder = encoding.createEncoder();
      encoding.writeVarUint(awEncoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        awEncoder,
        awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(awarenessStates.keys()))
      );
      ws.send(encoding.toUint8Array(awEncoder));
    }

    ws.on('message', (raw, isBinary) => {
      try {
        if (!checkRateLimit(ctx, 160)) return;
        const data =
          raw instanceof Buffer
            ? new Uint8Array(raw)
            : Array.isArray(raw)
              ? new Uint8Array(Buffer.concat(raw))
              : new Uint8Array(raw as ArrayBuffer);

        if (data.byteLength === 0 || data.byteLength > MAX_BINARY_FRAME_BYTES) return;
        if (!isBinary && data[0] === 0x7b) {
          // Ignore unexpected JSON text frame on binary channel
          return;
        }

        const decoder = decoding.createDecoder(data);
        const messageType = decoding.readVarUint(decoder);

        if (messageType === MESSAGE_SYNC) {
          const syncSubtype = decoding.peekVarUint(decoder);
          const isMutation =
            syncSubtype === syncProtocol.messageYjsSyncStep2 ||
            syncSubtype === syncProtocol.messageYjsUpdate;

          if (isMutation && ROLE_RANK[ctx.role] < ROLE_RANK.editor) {
            ws.close(4003, 'Write permission required to modify collaborative documents');
            return;
          }

          const replyEncoder = encoding.createEncoder();
          encoding.writeVarUint(replyEncoder, MESSAGE_SYNC);
          const origin: UpdateOrigin = {
            source: 'ws',
            actorId: ctx.user.id,
            socketTag: ctx.socketTag,
          };
          syncProtocol.readSyncMessage(decoder, replyEncoder, managed.ydoc, origin);

          if (encoding.length(replyEncoder) > 1 && ws.readyState === WebSocket.OPEN) {
            ws.send(encoding.toUint8Array(replyEncoder));
          }
        } else if (messageType === MESSAGE_AWARENESS) {
          const awUpdate = decoding.readVarUint8Array(decoder);
          // Track which Yjs clientIds this socket controls so we clean them up cleanly on disconnect
          const awDecoder = decoding.createDecoder(awUpdate);
          const count = decoding.readVarUint(awDecoder);
          for (let i = 0; i < count; i++) {
            const cId = decoding.readVarUint(awDecoder);
            decoding.readVarUint(awDecoder); // clock
            const stateJson = decoding.readVarString(awDecoder);
            if (stateJson !== 'null') {
              ctx.controlledClientIds.add(cId);
            } else {
              ctx.controlledClientIds.delete(cId);
            }
          }
          awarenessProtocol.applyAwarenessUpdate(room.awareness, awUpdate, ctx.socketTag);
        }
      } catch {
        // Ignore malformed Yjs binary frame safely without crashing server
      }
    });

    ws.on('close', () => {
      room.sockets.delete(ctx);
      if (ctx.controlledClientIds.size > 0) {
        awarenessProtocol.removeAwarenessStates(
          room.awareness,
          Array.from(ctx.controlledClientIds),
          ctx.socketTag
        );
      }
      if (kind === 'file') {
        flushFileCheckpoint(docKey);
      }
    });
  });

  return projectWss;
}
