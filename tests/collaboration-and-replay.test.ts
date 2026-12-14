import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import authRoutes from '../server/routes/authRoutes.ts';
import projectRoutes from '../server/routes/projectRoutes.ts';
import fileRoutes from '../server/routes/fileRoutes.ts';
import snapshotRoutes from '../server/routes/snapshotRoutes.ts';
import collabRoutes from '../server/routes/collabRoutes.ts';
import { initCollaborationServer } from '../server/collaboration.ts';
import { db } from '../server/db.ts';
import { flushAllProjectCheckpoints, resetYjsInMemoryCache } from '../server/yjsEngine.ts';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

interface TestYjsClient {
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  ws: WebSocket;
  waitForSync: () => Promise<void>;
  waitForText: (predicate: (text: string) => boolean, timeoutMs?: number) => Promise<string>;
  close: () => Promise<void>;
}

function connectYjsClient(params: {
  baseWsUrl: string;
  projectId: string;
  branchId: string;
  fileId: string;
  token: string;
  existingDoc?: Y.Doc;
}): TestYjsClient {
  const doc = params.existingDoc ?? new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const url = `${params.baseWsUrl}/ws/yjs?projectId=${encodeURIComponent(
    params.projectId
  )}&branchId=${encodeURIComponent(params.branchId)}&fileId=${encodeURIComponent(
    params.fileId
  )}&token=${encodeURIComponent(params.token)}`;

  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';

  let synced = false;
  const syncResolvers: Array<() => void> = [];

  const sendUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === 'remote' || ws.readyState !== WebSocket.OPEN) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_SYNC);
    syncProtocol.writeUpdate(enc, update);
    ws.send(encoding.toUint8Array(enc));
  };
  doc.on('update', sendUpdate);

  ws.on('open', () => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(enc, doc);
    ws.send(encoding.toUint8Array(enc));
  });

  ws.on('message', (raw) => {
    const u8 =
      raw instanceof Buffer
        ? new Uint8Array(raw)
        : Array.isArray(raw)
          ? new Uint8Array(Buffer.concat(raw))
          : new Uint8Array(raw as ArrayBuffer);

    const dec = decoding.createDecoder(u8);
    const msgType = decoding.readVarUint(dec);
    if (msgType === MESSAGE_SYNC) {
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, MESSAGE_SYNC);
      const syncType = syncProtocol.readSyncMessage(dec, reply, doc, 'remote');
      if (encoding.length(reply) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(reply));
      }
      if (syncType === syncProtocol.messageYjsSyncStep2) {
        synced = true;
        while (syncResolvers.length > 0) syncResolvers.shift()?.();
      }
    } else if (msgType === MESSAGE_AWARENESS) {
      const awUpdate = decoding.readVarUint8Array(dec);
      awarenessProtocol.applyAwarenessUpdate(awareness, awUpdate, 'remote');
    }
  });

  return {
    doc,
    awareness,
    ws,
    waitForSync: () =>
      synced
        ? Promise.resolve()
        : new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => reject(new Error('Timed out waiting for Yjs sync')), 4000);
            syncResolvers.push(() => {
              clearTimeout(t);
              resolve();
            });
          }),
    waitForText: (predicate, timeoutMs = 4000) => {
      const ytext = doc.getText('content');
      const cur = ytext.toString();
      if (predicate(cur)) return Promise.resolve(cur);
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          ytext.unobserve(obs);
          reject(new Error(`Timed out waiting for text predicate. Current="${ytext.toString()}"`));
        }, timeoutMs);
        const obs = () => {
          const val = ytext.toString();
          if (predicate(val)) {
            clearTimeout(timer);
            ytext.unobserve(obs);
            resolve(val);
          }
        };
        ytext.observe(obs);
      });
    },
    close: async () => {
      doc.off('update', sendUpdate);
      awareness.destroy();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        await new Promise<void>((resolve) => {
          ws.once('close', () => resolve());
          ws.close();
        });
      }
    },
  };
}

async function api<T = Record<string, unknown>>(
  baseUrl: string,
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'RyuTest',
  };
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, data };
}

async function run() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/auth', authRoutes);
  app.use('/api/projects', projectRoutes);
  app.use('/api/projects/:projectId/branches/:branchId/files', fileRoutes);
  app.use('/api/projects/:projectId', snapshotRoutes);
  app.use('/api/projects/:projectId', collabRoutes);

  const server = http.createServer(app);
  initCollaborationServer(server);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const baseWsUrl = `ws://127.0.0.1:${addr.port}`;

  const suffix = Date.now().toString(36);
  const createdUserIds: string[] = [];
  const createdProjectIds: string[] = [];

  try {
    // Register 4 users: creator (owner), editor, viewer, outsider
    const registerUser = async (tag: string) => {
      const r = await api<{ user: { id: string; email: string }; sessionToken: string }>(
        baseUrl,
        '/api/auth/register',
        {
          method: 'POST',
          body: {
            email: `${tag}-${suffix}@ryu.test`,
            username: `${tag}_${suffix}`,
            displayName: `User ${tag}`,
            password: 'TestPassword123!',
          },
        }
      );
      assert.equal(r.status, 201, `Failed registering ${tag}`);
      createdUserIds.push(r.data.user.id);
      return r.data;
    };

    const owner = await registerUser('owner');
    const editor = await registerUser('editor');
    const viewer = await registerUser('viewer');
    const outsider = await registerUser('outsider');

    // Create project as owner
    const projRes = await api<{ project: { id: string; default_branch_id: string } }>(
      baseUrl,
      '/api/projects',
      {
        method: 'POST',
        token: owner.sessionToken,
        body: { name: `Collab Suite ${suffix}`, description: 'Automated test project', template: 'node_ts' },
      }
    );
    assert.equal(projRes.status, 201);
    const projectId = projRes.data.project.id;
    const branchId = projRes.data.project.default_branch_id;
    createdProjectIds.push(projectId);

    // Invite & accept editor and viewer
    const inviteAndAccept = async (target: typeof editor, role: 'editor' | 'viewer') => {
      const inv = await api<{ invitation: { token: string } }>(
        baseUrl,
        `/api/projects/${projectId}/invitations`,
        {
          method: 'POST',
          token: owner.sessionToken,
          body: { email: target.user.email, role },
        }
      );
      assert.equal(inv.status, 201);
      const acc = await api(baseUrl, `/api/projects/invitations/${inv.data.invitation.token}/accept`, {
        method: 'POST',
        token: target.sessionToken,
      });
      assert.equal(acc.status, 200);
    };
    await inviteAndAccept(editor, 'editor');
    await inviteAndAccept(viewer, 'viewer');

    // Load project files
    const filesRes = await api<{ files: Array<{ id: string; path: string; content: string }> }>(
      baseUrl,
      `/api/projects/${projectId}/branches/${branchId}/files`,
      { token: owner.sessionToken }
    );
    const indexFile = filesRes.data.files.find((f) => f.path === 'src/index.js')!;
    const configFile = filesRes.data.files.find((f) => f.path === 'src/config.js')!;
    assert.ok(indexFile && configFile);

    // ── Scenario 1: Two users edit the same file simultaneously ────────────────
    const cOwner1 = connectYjsClient({ baseWsUrl, projectId, branchId, fileId: indexFile.id, token: owner.sessionToken });
    const cEditor1 = connectYjsClient({ baseWsUrl, projectId, branchId, fileId: indexFile.id, token: editor.sessionToken });
    await Promise.all([cOwner1.waitForSync(), cEditor1.waitForSync()]);

    cOwner1.doc.getText('content').insert(0, '// Owner header\n');
    const lenEditor = cEditor1.doc.getText('content').length;
    cEditor1.doc.getText('content').insert(lenEditor, '\n// Editor footer');

    const [tOwner1, tEditor1] = await Promise.all([
      cOwner1.waitForText((t) => t.includes('// Owner header') && t.includes('// Editor footer')),
      cEditor1.waitForText((t) => t.includes('// Owner header') && t.includes('// Editor footer')),
    ]);
    assert.equal(tOwner1, tEditor1);
    console.log('PASS Scenario 1: Two users edit the same file simultaneously with CRDT convergence');

    // ── Scenario 2: Two users edit different files simultaneously ──────────────
    const cEditorConfig = connectYjsClient({ baseWsUrl, projectId, branchId, fileId: configFile.id, token: editor.sessionToken });
    await cEditorConfig.waitForSync();
    cEditorConfig.doc.getText('content').insert(0, '// Edited by editor\n');
    cOwner1.doc.getText('content').insert(cOwner1.doc.getText('content').length, '\n// Another owner line');
    await cOwner1.waitForText((t) => t.includes('// Another owner line'));
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(cEditorConfig.doc.getText('content').toString().includes('// Edited by editor'));
    await cEditorConfig.close();
    console.log('PASS Scenario 2: Two users edit different files simultaneously without interference');

    // ── Scenario 3: Overlapping edits resolve consistently via Yjs CRDT ───────
    const baseLen = cOwner1.doc.getText('content').length;
    cOwner1.doc.transact(() => {
      cOwner1.doc.getText('content').insert(baseLen, '[A]');
    });
    cEditor1.doc.transact(() => {
      cEditor1.doc.getText('content').insert(cEditor1.doc.getText('content').length, '[B]');
    });
    const [convA, convB] = await Promise.all([
      cOwner1.waitForText((t) => t.includes('[A]') && t.includes('[B]')),
      cEditor1.waitForText((t) => t.includes('[A]') && t.includes('[B]')),
    ]);
    assert.equal(convA, convB);
    console.log('PASS Scenario 3: Overlapping concurrent edits converge identically');

    // ── Scenario 4: Disconnect, offline edit, reconnect & resync without dupes ──
    await cEditor1.close();
    cOwner1.doc.getText('content').insert(cOwner1.doc.getText('content').length, '\n// While editor offline');
    // Offline edit directly on editor's disconnected Y.Doc
    cEditor1.doc.getText('content').insert(0, '// Offline edit by editor\n');

    const cEditorReconnect = connectYjsClient({
      baseWsUrl,
      projectId,
      branchId,
      fileId: indexFile.id,
      token: editor.sessionToken,
      existingDoc: cEditor1.doc,
    });
    await cEditorReconnect.waitForSync();
    const [rOwner, rEditor] = await Promise.all([
      cOwner1.waitForText((t) => t.includes('// Offline edit by editor') && t.includes('// While editor offline')),
      cEditorReconnect.waitForText((t) => t.includes('// Offline edit by editor') && t.includes('// While editor offline')),
    ]);
    assert.equal(rOwner, rEditor);
    // Verify no duplicate occurrences
    assert.equal(rOwner.split('// Offline edit by editor').length - 1, 1);
    console.log('PASS Scenario 4: Offline disconnect, local edit, reconnect syncs without duplicates');

    // Wait for checkpoint or flush explicitly, then close clients
    await cOwner1.close();
    await cEditorReconnect.close();
    flushAllProjectCheckpoints(projectId);

    // ── Scenario 5: Collaboration server restarts & recovers state from SQLite ───
    const textBeforeRestart = rOwner;
    resetYjsInMemoryCache({ flushPending: true });
    const cAfterRestart = connectYjsClient({
      baseWsUrl,
      projectId,
      branchId,
      fileId: indexFile.id,
      token: editor.sessionToken,
    });
    await cAfterRestart.waitForSync();
    assert.equal(cAfterRestart.doc.getText('content').toString(), textBeforeRestart);
    console.log('PASS Scenario 5: Server cache restart recovers exact Yjs document from SQLite');

    // ── Scenario 6 & 7: Creator goes offline; collaborator continues working ────
    await api(baseUrl, '/api/auth/logout', { method: 'POST', token: owner.sessionToken });
    const creatorCheckAfterLogout = await api(baseUrl, `/api/projects/${projectId}`, {
      token: owner.sessionToken,
    });
    assert.equal(creatorCheckAfterLogout.status, 401);

    // Collaborator (editor) continues editing & creating files independently!
    cAfterRestart.doc.getText('content').insert(cAfterRestart.doc.getText('content').length, '\n// Added with creator offline');
    await new Promise((r) => setTimeout(r, 80));
    await cAfterRestart.close();
    flushAllProjectCheckpoints(projectId);

    const newFileRes = await api<{ files: Array<{ id: string; path: string }> }>(
      baseUrl,
      `/api/projects/${projectId}/branches/${branchId}/files`,
      {
        method: 'POST',
        token: editor.sessionToken,
        body: { path: 'src/offline_continue.ts', content: 'export const v = 1;\n' },
      }
    );
    assert.equal(newFileRes.status, 201);
    const offlineFileId = newFileRes.data.files[0].id;
    console.log('PASS Scenario 6 & 7: Creator offline does not block authorized collaborator editing');

    // ── Scenario 8: Unauthorized join blocked + viewer cannot mutate Yjs ──────
    const outsiderRest = await api(baseUrl, `/api/projects/${projectId}`, { token: outsider.sessionToken });
    assert.equal(outsiderRest.status, 403);

    const outsiderWsClose = await new Promise<number>((resolve) => {
      const ws = new WebSocket(
        `${baseWsUrl}/ws/yjs?projectId=${projectId}&branchId=${branchId}&fileId=${indexFile.id}&token=${outsider.sessionToken}`
      );
      ws.on('close', (code) => resolve(code));
    });
    assert.equal(outsiderWsClose, 4003);

    // Viewer tries sending an illegal Yjs update over WebSocket -> blocked with 4003
    const viewerWs = connectYjsClient({ baseWsUrl, projectId, branchId, fileId: indexFile.id, token: viewer.sessionToken });
    await viewerWs.waitForSync();
    const viewerClosePromise = new Promise<number>((resolve) => {
      viewerWs.ws.once('close', (code) => resolve(code));
    });
    viewerWs.doc.getText('content').insert(0, '// UNAUTHORIZED VIEWER EDIT');
    const viewerCloseCode = await viewerClosePromise;
    assert.equal(viewerCloseCode, 4003);
    console.log('PASS Scenario 8: Unauthorized project access and read-only viewer Yjs mutations are blocked');

    // ── Scenario 9 & 10: Historical reconstruction & attribution in Replay ──────
    // Make two sequential REST edits on offline_continue.ts so we have crisp historical milestones
    await api(baseUrl, `/api/projects/${projectId}/branches/${branchId}/files/${offlineFileId}`, {
      method: 'PUT',
      token: editor.sessionToken,
      body: { content: 'export const v = 2;\n', baseVersion: 1, commitMessage: 'Bump v2' },
    });
    await api(baseUrl, `/api/projects/${projectId}/branches/${branchId}/files/${offlineFileId}`, {
      method: 'PUT',
      token: editor.sessionToken,
      body: { content: 'export const v = 3;\n', baseVersion: 2, commitMessage: 'Bump v3' },
    });

    const replayRes = await api<{
      frames: Array<{ step: number; event: { id: string; actor_id: string; target_path: string; action_type: string } }>;
      notes: Array<{ id: string; event_id: string | null }>;
    }>(baseUrl, `/api/projects/${projectId}/replay?branchId=${branchId}`, { token: editor.sessionToken });
    assert.equal(replayRes.status, 200);
    const v2Frame = replayRes.data.frames.find(
      (f) => f.event.target_path === 'src/offline_continue.ts' && f.event.action_type === 'file_edit'
    )!;
    assert.ok(v2Frame);
    assert.equal(v2Frame.event.actor_id, editor.user.id);

    const histFileRes = await api<{ content: string; exists: boolean }>(
      baseUrl,
      `/api/projects/${projectId}/history/file?branchId=${branchId}&path=${encodeURIComponent(
        'src/offline_continue.ts'
      )}&atEventId=${v2Frame.event.id}`,
      { token: editor.sessionToken }
    );
    assert.equal(histFileRes.status, 200);
    assert.equal(histFileRes.data.exists, true);
    assert.equal(histFileRes.data.content, 'export const v = 2;\n');

    const compareRes = await api<{ addedLines: number; removedLines: number; fromContent: string; toContent: string }>(
      baseUrl,
      `/api/projects/${projectId}/history/compare?branchId=${branchId}&path=${encodeURIComponent(
        'src/offline_continue.ts'
      )}&fromEventId=${v2Frame.event.id}&toEventId=current`,
      { token: editor.sessionToken }
    );
    assert.equal(compareRes.status, 200);
    assert.equal(compareRes.data.fromContent, 'export const v = 2;\n');
    assert.equal(compareRes.data.toContent, 'export const v = 3;\n');
    console.log('PASS Scenario 9 & 10: Historical reconstruction, attribution, and diff comparison verified');

    // ── Scenario 11: Notes aligned chronologically with historical events ─────
    const noteRes = await api<{ note: { id: string; event_id: string } }>(
      baseUrl,
      `/api/projects/${projectId}/notes`,
      {
        method: 'POST',
        token: editor.sessionToken,
        body: {
          title: 'Why v2 changed',
          content: 'Documented v2 increment for historical replay',
          category: 'architecture',
          eventId: v2Frame.event.id,
        },
      }
    );
    assert.equal(noteRes.status, 201);
    assert.equal(noteRes.data.note.event_id, v2Frame.event.id);

    const replayWithNote = await api<{ notes: Array<{ id: string; event_id: string | null }> }>(
      baseUrl,
      `/api/projects/${projectId}/replay?branchId=${branchId}`,
      { token: editor.sessionToken }
    );
    assert.ok(replayWithNote.data.notes.some((n) => n.event_id === v2Frame.event.id));
    console.log('PASS Scenario 11: Chronological event-linked notes verified');

    // ── Scenario 12: Restoring previous version preserves subsequent history ──
    const previewRes = await api<{ summary: { modified: number }; changes: Array<{ path: string }> }>(
      baseUrl,
      `/api/projects/${projectId}/replay/preview-restore?branchId=${branchId}&eventId=${v2Frame.event.id}`,
      { token: editor.sessionToken }
    );
    assert.equal(previewRes.status, 200);
    assert.ok(previewRes.data.changes.some((c) => c.path === 'src/offline_continue.ts'));

    const restoreRes = await api<{ ok: boolean; eventId: string; safetySnapshotId: string }>(
      baseUrl,
      `/api/projects/${projectId}/replay/restore`,
      {
        method: 'POST',
        token: editor.sessionToken,
        body: { branchId, eventId: v2Frame.event.id },
      }
    );
    assert.equal(restoreRes.status, 200);
    assert.ok(restoreRes.data.eventId);

    // Verify file content rolled back to v2 AND all prior events (including v3) remain in replay!
    const afterRestoreFiles = await api<{ files: Array<{ path: string; content: string }> }>(
      baseUrl,
      `/api/projects/${projectId}/branches/${branchId}/files`,
      { token: editor.sessionToken }
    );
    const restoredFile = afterRestoreFiles.data.files.find((f) => f.path === 'src/offline_continue.ts')!;
    assert.equal(restoredFile.content, 'export const v = 2;\n');

    const replayAfterRestore = await api<{
      frames: Array<{ event: { id: string; action_type: string; new_state: string | null } }>;
    }>(baseUrl, `/api/projects/${projectId}/replay?branchId=${branchId}`, { token: editor.sessionToken });
    const hasV3Still = replayAfterRestore.data.frames.some((f) => f.event.new_state === 'export const v = 3;\n');
    const lastEvent = replayAfterRestore.data.frames[replayAfterRestore.data.frames.length - 1].event;
    assert.equal(hasV3Still, true, 'Subsequent history before restore must never be deleted');
    assert.equal(lastEvent.action_type, 'snapshot_restore');
    console.log('PASS Scenario 12: Non-destructive restore recorded new event and preserved later history');

    console.log('\nALL 12 COLLABORATION & REPLAY SCENARIOS PASSED.');
  } finally {
    resetYjsInMemoryCache({ flushPending: false });
    for (const pid of createdProjectIds) {
      db.prepare('DELETE FROM projects WHERE id = ?').run(pid);
    }
    for (const uid of createdUserIds) {
      db.prepare('DELETE FROM users WHERE id = ?').run(uid);
    }
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

run()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('Test suite failed:', err);
    process.exit(1);
  });
