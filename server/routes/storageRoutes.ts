import express from 'express';
import { db, newId, nowIso, recordActivity } from '../db.ts';
import { requireAuth, requireProjectRole, type AuthenticatedRequest } from '../permissions.ts';
import {
  encryptCredentials,
  getStorageProviderCatalog,
  validateSafeExternalUrl,
} from '../storageAdapters.ts';
import type { StorageProvider } from '../types.ts';

const router = express.Router({ mergeParams: true });

router.get('/storage', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const catalog = getStorageProviderCatalog();
  const connections = db
    .prepare(
      `SELECT id, project_id, user_id, provider, display_label, config_status, remote_folder, endpoint_url, last_sync_at, created_at
       FROM storage_connections
       WHERE project_id = ?
       ORDER BY created_at DESC`
    )
    .all(req.project!.id);

  res.json({ catalog, connections });
});

router.post('/storage', requireAuth, requireProjectRole('owner'), async (req: AuthenticatedRequest, res) => {
  const provider = String(req.body?.provider ?? '') as StorageProvider;
  const displayLabel = String(req.body?.displayLabel ?? '').trim();
  const remoteFolder = String(req.body?.remoteFolder ?? '/Ryu').trim() || '/Ryu';
  const endpointUrl = String(req.body?.endpointUrl ?? '').trim();
  const authToken = String(req.body?.authToken ?? '').trim();

  const catalog = getStorageProviderCatalog();
  const item = catalog.find((c) => c.provider === provider);
  if (!item) {
    res.status(400).json({ error: 'Unsupported storage provider.' });
    return;
  }

  if (provider !== 'custom_server') {
    if (!item.configured) {
      res.status(400).json({
        error: `${item.name} OAuth requires server environment variables: ${item.missingEnvVars.join(', ')}.`,
        missingEnvVars: item.missingEnvVars,
      });
      return;
    }

    const appUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
    const redirectUri = `${appUrl}${item.callbackPath}`;
    let authorizeUrl = '';
    if (provider === 'google_drive') {
      authorizeUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(
        process.env.GOOGLE_DRIVE_CLIENT_ID!
      )}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${encodeURIComponent(
        'https://www.googleapis.com/auth/drive.file'
      )}&access_type=offline`;
    } else if (provider === 'dropbox') {
      authorizeUrl = `https://www.dropbox.com/oauth2/authorize?client_id=${encodeURIComponent(
        process.env.DROPBOX_CLIENT_ID!
      )}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&token_access_type=offline`;
    } else if (provider === 'onedrive') {
      authorizeUrl = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=${encodeURIComponent(
        process.env.ONEDRIVE_CLIENT_ID!
      )}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${encodeURIComponent(
        'Files.ReadWrite.AppFolder offline_access'
      )}`;
    }

    res.json({ authorizeUrl, provider, redirectUri });
    return;
  }

  // User-owned custom server adapter (real reachability test + SSRF guard)
  if (!endpointUrl) {
    res.status(400).json({ error: 'Endpoint URL is required for custom servers.' });
    return;
  }

  let validatedUrl: URL;
  try {
    validatedUrl = await validateSafeExternalUrl(endpointUrl);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid endpoint URL.' });
    return;
  }

  // Probe the remote server honestly with OPTIONS/HEAD
  let probeStatus = 0;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const headers: Record<string, string> = {};
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const probe = await fetch(validatedUrl.toString(), {
      method: 'OPTIONS',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timeout);
    probeStatus = probe.status;
  } catch (err) {
    res.status(502).json({
      error: `Could not reach custom storage server at ${validatedUrl.origin}: ${
        err instanceof Error ? err.message : 'Connection failed'
      }`,
    });
    return;
  }

  if (probeStatus >= 500) {
    res.status(502).json({ error: `Remote server returned HTTP ${probeStatus}.` });
    return;
  }

  const credResult = authToken ? encryptCredentials(authToken) : { encrypted: '', persistent: true };
  if (authToken && !credResult.persistent) {
    res.status(400).json({
      error: 'STORAGE_ENCRYPTION_KEY environment variable must be configured on the server before storing private storage credentials.',
    });
    return;
  }

  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO storage_connections
      (id, project_id, user_id, provider, display_label, config_status, remote_folder, endpoint_url, encrypted_credentials, last_sync_at, created_at)
     VALUES (?, ?, ?, 'custom_server', ?, 'connected', ?, ?, ?, ?, ?)`
  ).run(
    id,
    req.project!.id,
    req.user!.id,
    displayLabel || validatedUrl.host,
    remoteFolder,
    validatedUrl.toString(),
    credResult.encrypted,
    ts,
    ts
  );

  recordActivity({
    projectId: req.project!.id,
    actorId: req.user!.id,
    actionType: 'storage_connect',
    summary: `Connected custom storage server "${displayLabel || validatedUrl.host}"`,
  });

  const connection = db
    .prepare(
      'SELECT id, project_id, user_id, provider, display_label, config_status, remote_folder, endpoint_url, last_sync_at, created_at FROM storage_connections WHERE id = ?'
    )
    .get(id);

  res.status(201).json({ connection, probeStatus });
});

router.delete('/storage/:connectionId', requireAuth, requireProjectRole('owner'), (req: AuthenticatedRequest, res) => {
  db.prepare('DELETE FROM storage_connections WHERE id = ? AND project_id = ?').run(
    req.params.connectionId,
    req.project!.id
  );
  res.json({ ok: true });
});

export default router;
