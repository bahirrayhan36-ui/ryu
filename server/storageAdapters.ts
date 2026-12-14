import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { StorageProvider } from './types.ts';

export interface StorageProviderCatalogItem {
  provider: StorageProvider;
  name: string;
  authType: 'oauth2' | 'webdav_http';
  configured: boolean;
  missingEnvVars: string[];
  description: string;
  callbackPath?: string;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    return norm === '::1' || norm.startsWith('fc') || norm.startsWith('fd') || norm.startsWith('fe80:');
  }
  return true;
}

export async function validateSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// or https:// storage endpoints are permitted.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Private or loopback hostnames are blocked for security.');
  }
  if (net.isIP(hostname) && isPrivateIp(hostname)) {
    throw new Error('Private or loopback IP addresses are blocked.');
  }
  const resolved = await dns.lookup(hostname, { all: true });
  for (const entry of resolved) {
    if (isPrivateIp(entry.address)) {
      throw new Error('Endpoint resolves to a restricted private network address.');
    }
  }
  return parsed;
}

export function getStorageProviderCatalog(): StorageProviderCatalogItem[] {
  const gMissing = [
    !process.env.GOOGLE_DRIVE_CLIENT_ID ? 'GOOGLE_DRIVE_CLIENT_ID' : '',
    !process.env.GOOGLE_DRIVE_CLIENT_SECRET ? 'GOOGLE_DRIVE_CLIENT_SECRET' : '',
  ].filter(Boolean);

  const dMissing = [
    !process.env.DROPBOX_CLIENT_ID ? 'DROPBOX_CLIENT_ID' : '',
    !process.env.DROPBOX_CLIENT_SECRET ? 'DROPBOX_CLIENT_SECRET' : '',
  ].filter(Boolean);

  const oMissing = [
    !process.env.ONEDRIVE_CLIENT_ID ? 'ONEDRIVE_CLIENT_ID' : '',
    !process.env.ONEDRIVE_CLIENT_SECRET ? 'ONEDRIVE_CLIENT_SECRET' : '',
  ].filter(Boolean);

  return [
    {
      provider: 'google_drive',
      name: 'Google Drive',
      authType: 'oauth2',
      configured: gMissing.length === 0,
      missingEnvVars: gMissing,
      description: 'Mirror project snapshots and archive exports to a dedicated folder in Google Drive via OAuth 2.0.',
      callbackPath: '/api/storage/oauth/google_drive/callback',
    },
    {
      provider: 'dropbox',
      name: 'Dropbox',
      authType: 'oauth2',
      configured: dMissing.length === 0,
      missingEnvVars: dMissing,
      description: 'Sync named checkpoints and bundle backups to Dropbox App Folder storage via OAuth 2.0.',
      callbackPath: '/api/storage/oauth/dropbox/callback',
    },
    {
      provider: 'onedrive',
      name: 'Microsoft OneDrive',
      authType: 'oauth2',
      configured: oMissing.length === 0,
      missingEnvVars: oMissing,
      description: 'Back up project workspaces to Microsoft OneDrive via Microsoft Graph OAuth 2.0.',
      callbackPath: '/api/storage/oauth/onedrive/callback',
    },
    {
      provider: 'custom_server',
      name: 'User-Owned Server (WebDAV / HTTP)',
      authType: 'webdav_http',
      configured: true,
      missingEnvVars: [],
      description: 'Connect your own Nextcloud, WebDAV, or private HTTP object server with SSRF-protected verification.',
    },
  ];
}

export function encryptCredentials(payload: string): { encrypted: string; persistent: boolean } {
  const envKey = process.env.STORAGE_ENCRYPTION_KEY;
  if (!envKey) {
    return { encrypted: '', persistent: false };
  }
  const key = crypto.createHash('sha256').update(envKey, 'utf8').digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encrypted: `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`,
    persistent: true,
  };
}
