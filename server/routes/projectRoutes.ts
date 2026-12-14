import crypto from 'node:crypto';
import express from 'express';
import JSZip from 'jszip';
import { getOnlineMembers, getRecentlyDisconnectedMembers, broadcastToProject } from '../collaboration.ts';
import { createSnapshotRecord, db, detectLanguage, newId, nowIso, recordActivity } from '../db.ts';
import { flushAllProjectCheckpoints } from '../yjsEngine.ts';
import { requireAuth, requireProjectRole, ROLE_RANK, type AuthenticatedRequest } from '../permissions.ts';
import type { ProjectRole } from '../types.ts';

const router = express.Router();

function getStarterFiles(template: string): Array<{ path: string; isFolder: boolean; content: string }> {
  if (template === 'node_ts') {
    return [
      { path: 'src', isFolder: true, content: '' },
      {
        path: 'README.md',
        isFolder: false,
        content: '# Service Workspace\n\nCollaborate on modules, document architecture decisions, and track changes in Ryu.\n',
      },
      {
        path: 'package.json',
        isFolder: false,
        content: JSON.stringify(
          { name: 'ryu-service', version: '1.0.0', type: 'module', scripts: { start: 'node src/index.js' } },
          null,
          2
        ),
      },
      {
        path: 'src/index.js',
        isFolder: false,
        content:
          "export function greetCollaborator(name) {\n  return `Hello, ${name}! Ready to build together.`;\n}\n\nconsole.log(greetCollaborator('Team'));\n",
      },
      {
        path: 'src/config.js',
        isFolder: false,
        content: "export const config = {\n  serviceName: 'ryu-service',\n  environment: 'development',\n  port: 8080,\n};\n",
      },
    ];
  }

  if (template === 'python_data') {
    return [
      { path: 'pipelines', isFolder: true, content: '' },
      {
        path: 'README.md',
        isFolder: false,
        content: '# Data Pipeline Project\n\nShared Python workspace with version snapshots and team notes.\n',
      },
      {
        path: 'pipelines/transform.py',
        isFolder: false,
        content:
          "def normalize_records(records):\n    return [r.strip().lower() for r in records if r and r.strip()]\n\nif __name__ == '__main__':\n    sample = [' Alpha ', 'Beta', '']\n    print(normalize_records(sample))\n",
      },
    ];
  }

  if (template === 'web_app') {
    return [
      { path: 'src', isFolder: true, content: '' },
      {
        path: 'index.html',
        isFolder: false,
        content:
          '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <title>Web App</title>\n    <link rel="stylesheet" href="src/styles.css" />\n  </head>\n  <body>\n    <main id="app"><h1>Hello from Ryu</h1></main>\n    <script src="src/main.js"></script>\n  </body>\n</html>\n',
      },
      {
        path: 'src/styles.css',
        isFolder: false,
        content: 'body {\n  font-family: system-ui, sans-serif;\n  margin: 2rem;\n  color: #0f172a;\n}\n',
      },
      {
        path: 'src/main.js',
        isFolder: false,
        content: "const root = document.getElementById('app');\nconsole.log('App initialized:', Boolean(root));\n",
      },
    ];
  }

  return [
    {
      path: 'README.md',
      isFolder: false,
      content: '# New Ryu Project\n\nStart adding files, inviting collaborators, and capturing snapshots.\n',
    },
  ];
}

router.get('/', requireAuth, (req: AuthenticatedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT
         p.*,
         pm.role AS my_role,
         owner.display_name AS owner_name,
         owner.username AS owner_username,
         (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS member_count,
         (SELECT COUNT(*) FROM files f WHERE f.project_id = p.id AND f.branch_id = p.default_branch_id AND f.is_deleted = 0 AND f.is_folder = 0) AS file_count,
         (SELECT COUNT(*) FROM branches b WHERE b.project_id = p.id) AS branch_count
       FROM projects p
       JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = ?
       JOIN users owner ON owner.id = p.owner_id
       ORDER BY p.updated_at DESC`
    )
    .all(req.user!.id);

  res.json({ projects: rows });
});

router.post('/', requireAuth, (req: AuthenticatedRequest, res) => {
  const name = String(req.body?.name ?? '').trim();
  const description = String(req.body?.description ?? '').trim().slice(0, 500);
  const visibility = req.body?.visibility === 'team' ? 'team' : 'private';
  const template = String(req.body?.template ?? 'node_ts');

  if (!name || name.length > 80) {
    res.status(400).json({ error: 'Project name is required (max 80 characters).' });
    return;
  }

  const projectId = newId();
  const branchId = newId();
  const ts = nowIso();

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO projects (id, name, description, owner_id, default_branch_id, visibility, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(projectId, name, description, req.user!.id, branchId, visibility, ts, ts);

    db.prepare(
      `INSERT INTO project_members (id, project_id, user_id, role, added_by, created_at)
       VALUES (?, ?, ?, 'owner', ?, ?)`
    ).run(newId(), projectId, req.user!.id, req.user!.id, ts);

    db.prepare(
      `INSERT INTO branches (id, project_id, name, base_branch_id, created_by, created_at, is_default)
       VALUES (?, ?, 'main', NULL, ?, ?, 1)`
    ).run(branchId, projectId, req.user!.id, ts);

    const starter = getStarterFiles(template);
    for (const item of starter) {
      const fileName = item.path.split('/').pop() || item.path;
      db.prepare(
        `INSERT INTO files (id, project_id, branch_id, path, name, is_folder, content, language, version, is_deleted, updated_by, updated_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`
      ).run(
        newId(),
        projectId,
        branchId,
        item.path,
        fileName,
        item.isFolder ? 1 : 0,
        item.content,
        item.isFolder ? 'folder' : detectLanguage(item.path),
        req.user!.id,
        ts,
        ts
      );
    }

    createSnapshotRecord({
      projectId,
      branchId,
      name: 'Initial Workspace',
      description: `Project created with ${template} template`,
      isAuto: true,
      createdBy: req.user!.id,
    });

    recordActivity({
      projectId,
      branchId,
      actorId: req.user!.id,
      actionType: 'project_create',
      summary: `Created project "${name}"`,
      commitMessage: 'Initial project setup',
    });
  });

  tx();
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  res.status(201).json({ project });
});

router.get('/:projectId', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const projectId = req.project!.id;
  const branches = db
    .prepare(
      `SELECT b.*, u.display_name AS created_by_name
       FROM branches b
       JOIN users u ON u.id = b.created_by
       WHERE b.project_id = ?
       ORDER BY b.is_default DESC, b.created_at ASC`
    )
    .all(projectId);

  const members = db
    .prepare(
      `SELECT pm.id, pm.role, pm.created_at, u.id AS user_id, u.email, u.username, u.display_name, u.avatar_color, u.bio
       FROM project_members pm
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = ?
       ORDER BY CASE pm.role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 WHEN 'editor' THEN 3 WHEN 'reviewer' THEN 4 ELSE 5 END, u.display_name ASC`
    )
    .all(projectId);

  const invitations =
    ROLE_RANK[req.memberRole!] >= ROLE_RANK.admin
      ? db
          .prepare(
            `SELECT i.*, u.display_name AS invited_by_name
             FROM project_invitations i
             JOIN users u ON u.id = i.invited_by
             WHERE i.project_id = ? AND i.status = 'pending'
             ORDER BY i.created_at DESC`
          )
          .all(projectId)
      : [];

  res.json({
    project: req.project,
    myRole: req.memberRole,
    branches,
    members,
    invitations,
    onlineMembers: getOnlineMembers(projectId),
    recentlyDisconnected: getRecentlyDisconnectedMembers(projectId),
  });
});

router.patch('/:projectId', requireAuth, requireProjectRole('admin'), (req: AuthenticatedRequest, res) => {
  const name = String(req.body?.name ?? req.project!.name).trim();
  const description = String(req.body?.description ?? req.project!.description).trim().slice(0, 500);
  const visibility = req.body?.visibility === 'team' ? 'team' : req.body?.visibility === 'private' ? 'private' : req.project!.visibility;

  if (!name || name.length > 80) {
    res.status(400).json({ error: 'Project name must be 1-80 characters.' });
    return;
  }

  db.prepare('UPDATE projects SET name = ?, description = ?, visibility = ?, updated_at = ? WHERE id = ?').run(
    name,
    description,
    visibility,
    nowIso(),
    req.project!.id
  );

  recordActivity({
    projectId: req.project!.id,
    actorId: req.user!.id,
    actionType: 'project_settings',
    summary: `Updated project settings (${name}, ${visibility})`,
  });

  const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.project!.id);
  broadcastToProject(req.project!.id, 'project:updated', { project: updated });
  res.json({ project: updated });
});

router.delete('/:projectId', requireAuth, requireProjectRole('owner'), (req: AuthenticatedRequest, res) => {
  db.prepare('DELETE FROM projects WHERE id = ?').run(req.project!.id);
  broadcastToProject(req.project!.id, 'project:deleted', { projectId: req.project!.id });
  res.json({ ok: true });
});

router.post('/:projectId/invitations', requireAuth, requireProjectRole('admin'), (req: AuthenticatedRequest, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const role = String(req.body?.role ?? 'editor') as ProjectRole;
  const allowedInviteRoles: ProjectRole[] = ['admin', 'editor', 'reviewer', 'viewer'];

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Valid collaborator email is required.' });
    return;
  }
  if (!allowedInviteRoles.includes(role)) {
    res.status(400).json({ error: 'Invalid role selected.' });
    return;
  }
  if (role === 'admin' && req.memberRole !== 'owner') {
    res.status(403).json({ error: 'Only the project owner can invite administrators.' });
    return;
  }

  const existingUser = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email) as
    | { id: string }
    | undefined;
  if (existingUser) {
    const alreadyMember = db
      .prepare('SELECT id FROM project_members WHERE project_id = ? AND user_id = ?')
      .get(req.project!.id, existingUser.id);
    if (alreadyMember) {
      res.status(409).json({ error: 'This user is already a collaborator on the project.' });
      return;
    }
  }

  const token = crypto.randomBytes(16).toString('hex');
  const id = newId();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO project_invitations (id, project_id, email, role, token, invited_by, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
  ).run(id, req.project!.id, email, role, token, req.user!.id, ts);

  recordActivity({
    projectId: req.project!.id,
    actorId: req.user!.id,
    actionType: 'member_invite',
    summary: `Invited ${email} as ${role}`,
  });

  const invitation = db.prepare('SELECT * FROM project_invitations WHERE id = ?').get(id);
  res.status(201).json({ invitation });
});

router.delete('/:projectId/invitations/:invitationId', requireAuth, requireProjectRole('admin'), (req: AuthenticatedRequest, res) => {
  db.prepare("UPDATE project_invitations SET status = 'revoked' WHERE id = ? AND project_id = ?").run(
    req.params.invitationId,
    req.project!.id
  );
  res.json({ ok: true });
});

router.post('/invitations/:token/accept', requireAuth, (req: AuthenticatedRequest, res) => {
  const token = req.params.token.trim();
  const invite = db
    .prepare("SELECT * FROM project_invitations WHERE token = ? AND status = 'pending'")
    .get(token) as
    | {
        id: string;
        project_id: string;
        email: string;
        role: ProjectRole;
      }
    | undefined;

  if (!invite) {
    res.status(404).json({ error: 'Invitation not found or already used.' });
    return;
  }

  // Verify email matches if invite was targeted to a specific registered email
  if (invite.email.toLowerCase() !== req.user!.email.toLowerCase()) {
    res.status(403).json({
      error: `This invitation was issued for ${invite.email}. Sign in with that account to accept.`,
    });
    return;
  }

  const ts = nowIso();
  const tx = db.transaction(() => {
    const existing = db
      .prepare('SELECT id FROM project_members WHERE project_id = ? AND user_id = ?')
      .get(invite.project_id, req.user!.id);
    if (!existing) {
      db.prepare(
        `INSERT INTO project_members (id, project_id, user_id, role, added_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(newId(), invite.project_id, req.user!.id, invite.role, req.user!.id, ts);
    }
    db.prepare("UPDATE project_invitations SET status = 'accepted', accepted_at = ? WHERE id = ?").run(
      ts,
      invite.id
    );
    recordActivity({
      projectId: invite.project_id,
      actorId: req.user!.id,
      actionType: 'member_join',
      summary: `${req.user!.displayName} joined as ${invite.role}`,
    });
  });

  tx();
  broadcastToProject(invite.project_id, 'members:updated', {});
  res.json({ projectId: invite.project_id });
});

router.patch('/:projectId/members/:userId', requireAuth, requireProjectRole('admin'), (req: AuthenticatedRequest, res) => {
  const targetUserId = req.params.userId;
  const newRole = String(req.body?.role ?? '') as ProjectRole;
  const validRoles: ProjectRole[] = ['admin', 'editor', 'reviewer', 'viewer'];

  if (!validRoles.includes(newRole)) {
    res.status(400).json({ error: 'Invalid role.' });
    return;
  }

  const target = db
    .prepare('SELECT pm.role, u.display_name FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? AND pm.user_id = ?')
    .get(req.project!.id, targetUserId) as { role: ProjectRole; display_name: string } | undefined;

  if (!target) {
    res.status(404).json({ error: 'Collaborator not found.' });
    return;
  }
  if (target.role === 'owner') {
    res.status(403).json({ error: 'Cannot change the owner role directly. Use ownership transfer instead.' });
    return;
  }
  if ((target.role === 'admin' || newRole === 'admin') && req.memberRole !== 'owner') {
    res.status(403).json({ error: 'Only the project owner can assign or modify administrator roles.' });
    return;
  }

  db.prepare('UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?').run(
    newRole,
    req.project!.id,
    targetUserId
  );

  recordActivity({
    projectId: req.project!.id,
    actorId: req.user!.id,
    actionType: 'role_change',
    summary: `Changed ${target.display_name}'s role from ${target.role} to ${newRole}`,
    previousState: target.role,
    newState: newRole,
  });

  broadcastToProject(req.project!.id, 'members:updated', {});
  res.json({ ok: true });
});

router.delete('/:projectId/members/:userId', requireAuth, requireProjectRole('viewer'), (req: AuthenticatedRequest, res) => {
  const targetUserId = req.params.userId;
  const isSelf = targetUserId === req.user!.id;

  if (!isSelf && ROLE_RANK[req.memberRole!] < ROLE_RANK.admin) {
    res.status(403).json({ error: 'Only admins or the owner can remove collaborators.' });
    return;
  }

  const target = db
    .prepare('SELECT pm.role, u.display_name FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? AND pm.user_id = ?')
    .get(req.project!.id, targetUserId) as { role: ProjectRole; display_name: string } | undefined;

  if (!target) {
    res.status(404).json({ error: 'Member not found.' });
    return;
  }
  if (target.role === 'owner') {
    res.status(403).json({ error: 'Project owner cannot be removed. Transfer ownership first.' });
    return;
  }
  if (target.role === 'admin' && !isSelf && req.memberRole !== 'owner') {
    res.status(403).json({ error: 'Only the owner can remove administrators.' });
    return;
  }

  db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(
    req.project!.id,
    targetUserId
  );

  recordActivity({
    projectId: req.project!.id,
    actorId: req.user!.id,
    actionType: 'role_change',
    summary: isSelf ? `${target.display_name} left the project` : `Removed ${target.display_name} from project`,
  });

  broadcastToProject(req.project!.id, 'members:updated', {});
  res.json({ ok: true });
});

router.post('/:projectId/transfer-ownership', requireAuth, requireProjectRole('owner'), (req: AuthenticatedRequest, res) => {
  const targetUserId = String(req.body?.targetUserId ?? '');
  if (!targetUserId || targetUserId === req.user!.id) {
    res.status(400).json({ error: 'Select a different collaborator to transfer ownership to.' });
    return;
  }

  const target = db
    .prepare('SELECT pm.role, u.display_name FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = ? AND pm.user_id = ?')
    .get(req.project!.id, targetUserId) as { role: ProjectRole; display_name: string } | undefined;

  if (!target) {
    res.status(404).json({ error: 'Target user must be an existing project collaborator.' });
    return;
  }

  const tx = db.transaction(() => {
    db.prepare('UPDATE projects SET owner_id = ?, updated_at = ? WHERE id = ?').run(
      targetUserId,
      nowIso(),
      req.project!.id
    );
    db.prepare("UPDATE project_members SET role = 'admin' WHERE project_id = ? AND user_id = ?").run(
      req.project!.id,
      req.user!.id
    );
    db.prepare("UPDATE project_members SET role = 'owner' WHERE project_id = ? AND user_id = ?").run(
      req.project!.id,
      targetUserId
    );
    recordActivity({
      projectId: req.project!.id,
      actorId: req.user!.id,
      actionType: 'ownership_transfer',
      summary: `Transferred project ownership to ${target.display_name}`,
    });
  });

  tx();
  broadcastToProject(req.project!.id, 'members:updated', {});
  res.json({ ok: true });
});

router.get('/:projectId/export', requireAuth, requireProjectRole('viewer'), async (req: AuthenticatedRequest, res) => {
  const branchId = String(req.query.branchId ?? req.project!.default_branch_id);
  const branch = db
    .prepare('SELECT id, name FROM branches WHERE id = ? AND project_id = ?')
    .get(branchId, req.project!.id) as { id: string; name: string } | undefined;

  if (!branch) {
    res.status(404).json({ error: 'Branch not found.' });
    return;
  }

  flushAllProjectCheckpoints(req.project!.id);

  const files = db
    .prepare(
      `SELECT path, is_folder, content
       FROM files
       WHERE project_id = ? AND branch_id = ? AND is_deleted = 0
       ORDER BY path ASC`
    )
    .all(req.project!.id, branch.id) as Array<{ path: string; is_folder: number; content: string }>;

  const zip = new JSZip();
  for (const f of files) {
    if (f.is_folder) {
      zip.folder(f.path);
    } else {
      zip.file(f.path, f.content);
    }
  }

  const notes = db
    .prepare(
      `SELECT n.category, n.title, n.content, n.file_path, n.created_at, u.display_name
       FROM notes n JOIN users u ON u.id = n.author_id
       WHERE n.project_id = ?
       ORDER BY n.created_at ASC`
    )
    .all(req.project!.id) as Array<{
    category: string;
    title: string;
    content: string;
    file_path: string | null;
    created_at: string;
    display_name: string;
  }>;

  if (notes.length > 0) {
    const notesMd = notes
      .map(
        (n) =>
          `## [${n.category}] ${n.title}\n*By ${n.display_name} on ${n.created_at}${n.file_path ? ` · File: ${n.file_path}` : ''}*\n\n${n.content}\n`
      )
      .join('\n---\n\n');
    zip.file('RYU_NOTEBOOK.md', notesMd);
  }

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const safeName = req.project!.name.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() || 'project';
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}-${branch.name}.zip"`);
  res.send(buffer);
});

export default router;
