import express from 'express';
import {
  clearSessionCookie,
  createRateLimiter,
  createSession,
  hashPassword,
  setSessionCookie,
  toPublicUser,
  verifyPassword,
} from '../auth.ts';
import { db, newId, nowIso } from '../db.ts';
import { requireAuth, type AuthenticatedRequest } from '../permissions.ts';
import type { UserRow } from '../types.ts';

const router = express.Router();
const authLimiter = createRateLimiter(30, 60_000);

const AVATAR_COLORS = ['#0EA5E9', '#10B981', '#F59E0B', '#EC4899', '#8B5CF6', '#14B8A6'];

router.post('/register', authLimiter, (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const username = String(req.body?.username ?? '').trim().toLowerCase();
  const displayName = String(req.body?.displayName ?? '').trim();
  const password = String(req.body?.password ?? '');
  const deviceLabel = String(req.body?.deviceLabel ?? req.headers['user-agent'] ?? 'Web Browser');

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Please provide a valid email address.' });
    return;
  }
  if (!/^[a-z0-9_-]{3,30}$/.test(username)) {
    res.status(400).json({ error: 'Username must be 3-30 characters (lowercase letters, numbers, _ or -).' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    return;
  }
  if (!displayName || displayName.length > 60) {
    res.status(400).json({ error: 'Display name is required (max 60 characters).' });
    return;
  }

  const existing = db
    .prepare('SELECT id FROM users WHERE email = ? OR username = ?')
    .get(email, username);
  if (existing) {
    res.status(409).json({ error: 'An account with this email or username already exists.' });
    return;
  }

  const userId = newId();
  const createdAt = nowIso();
  const avatarColor = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
  const passwordHash = hashPassword(password);

  db.prepare(
    `INSERT INTO users (id, email, username, display_name, bio, avatar_color, password_hash, created_at)
     VALUES (?, ?, ?, ?, '', ?, ?, ?)`
  ).run(userId, email, username, displayName, avatarColor, passwordHash, createdAt);

  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow;
  const session = createSession(userId, deviceLabel);
  setSessionCookie(res, session.token);

  res.status(201).json({
    user: toPublicUser(userRow),
    sessionToken: session.token,
  });
});

router.post('/login', authLimiter, (req, res) => {
  const identifier = String(req.body?.identifier ?? req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const deviceLabel = String(req.body?.deviceLabel ?? req.headers['user-agent'] ?? 'Web Browser');

  if (!identifier || !password) {
    res.status(400).json({ error: 'Email/username and password are required.' });
    return;
  }

  const userRow = db
    .prepare('SELECT * FROM users WHERE email = ? OR username = ?')
    .get(identifier, identifier) as UserRow | undefined;

  if (!userRow || !verifyPassword(password, userRow.password_hash)) {
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  const session = createSession(userRow.id, deviceLabel);
  setSessionCookie(res, session.token);

  res.json({
    user: toPublicUser(userRow),
    sessionToken: session.token,
  });
});

router.post('/logout', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.tokenHash) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.tokenHash);
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const pendingInvitations = db
    .prepare(
      `SELECT i.id, i.project_id, i.role, i.token, i.created_at, p.name AS project_name, u.display_name AS invited_by_name
       FROM project_invitations i
       JOIN projects p ON p.id = i.project_id
       JOIN users u ON u.id = i.invited_by
       WHERE LOWER(i.email) = LOWER(?) AND i.status = 'pending'
       ORDER BY i.created_at DESC`
    )
    .all(req.user!.email);

  res.json({ user: req.user, pendingInvitations });
});

router.patch('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const displayName = String(req.body?.displayName ?? req.user!.displayName).trim();
  const bio = String(req.body?.bio ?? req.user!.bio).trim().slice(0, 240);
  const avatarColor = String(req.body?.avatarColor ?? req.user!.avatarColor);

  if (!displayName || displayName.length > 60) {
    res.status(400).json({ error: 'Display name must be between 1 and 60 characters.' });
    return;
  }
  if (!/^#[0-9A-Fa-f]{6}$/.test(avatarColor)) {
    res.status(400).json({ error: 'Invalid color format.' });
    return;
  }

  db.prepare('UPDATE users SET display_name = ?, bio = ?, avatar_color = ? WHERE id = ?').run(
    displayName,
    bio,
    avatarColor,
    req.user!.id
  );

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as UserRow;
  res.json({ user: toPublicUser(updated) });
});

router.get('/sessions', requireAuth, (req: AuthenticatedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT token_hash, device_label, created_at, expires_at, last_seen_at
       FROM sessions
       WHERE user_id = ?
       ORDER BY last_seen_at DESC`
    )
    .all(req.user!.id) as Array<{
    token_hash: string;
    device_label: string;
    created_at: string;
    expires_at: string;
    last_seen_at: string;
  }>;

  res.json({
    sessions: rows.map((s) => ({
      idPrefix: s.token_hash.slice(0, 12),
      deviceLabel: s.device_label,
      createdAt: s.created_at,
      expiresAt: s.expires_at,
      lastSeenAt: s.last_seen_at,
      isCurrent: s.token_hash === req.tokenHash,
    })),
  });
});

router.delete('/sessions/:idPrefix', requireAuth, (req: AuthenticatedRequest, res) => {
  const prefix = req.params.idPrefix;
  const rows = db
    .prepare('SELECT token_hash FROM sessions WHERE user_id = ?')
    .all(req.user!.id) as Array<{ token_hash: string }>;
  const target = rows.find((r) => r.token_hash.startsWith(prefix));
  if (!target) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(target.token_hash);
  res.json({ ok: true });
});

export default router;
