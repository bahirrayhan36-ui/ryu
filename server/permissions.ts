import type { Request, Response, NextFunction } from 'express';
import { extractAuthToken, validateSessionToken } from './auth.ts';
import { db } from './db.ts';
import type { ProjectRole, ProjectRow, PublicUser } from './types.ts';

export const ROLE_RANK: Record<ProjectRole, number> = {
  viewer: 1,
  reviewer: 2,
  editor: 3,
  admin: 4,
  owner: 5,
};

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
  tokenHash?: string;
  project?: ProjectRow;
  memberRole?: ProjectRole;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const { token, source } = extractAuthToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  // CSRF defense for cookie-authenticated state-changing requests
  if (source === 'cookie' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const requestedWith = req.headers['x-requested-with'];
    const origin = req.headers.origin;
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    const originMatchesHost =
      typeof origin === 'string' &&
      typeof host === 'string' &&
      (() => {
        try {
          return new URL(origin).host === host;
        } catch {
          return false;
        }
      })();
    if (requestedWith !== 'RyuWorkspace' && !originMatchesHost) {
      res.status(403).json({ error: 'Cross-site request blocked' });
      return;
    }
  }

  const validated = validateSessionToken(token);
  if (!validated) {
    res.status(401).json({ error: 'Session expired or invalid' });
    return;
  }

  req.user = validated.user;
  req.tokenHash = validated.tokenHash;
  next();
}

export function getMemberRole(projectId: string, userId: string): ProjectRole | null {
  const row = db
    .prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?')
    .get(projectId, userId) as { role: ProjectRole } | undefined;
  return row?.role ?? null;
}

export function requireProjectRole(minRole: ProjectRole) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const projectId = req.params.projectId;
    if (!projectId || !req.user) {
      res.status(400).json({ error: 'Missing project context' });
      return;
    }

    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
      | ProjectRow
      | undefined;
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const role = getMemberRole(projectId, req.user.id);
    if (!role) {
      res.status(403).json({ error: 'You do not have access to this project' });
      return;
    }

    if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
      res.status(403).json({
        error: `Insufficient permissions. Requires ${minRole} role or higher (your role: ${role}).`,
      });
      return;
    }

    req.project = project;
    req.memberRole = role;
    next();
  };
}
