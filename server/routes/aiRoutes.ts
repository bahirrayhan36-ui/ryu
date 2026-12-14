import express from 'express';
import { runRyuAssistant, type AssistantAction } from '../ai.ts';
import { db } from '../db.ts';
import { requireAuth, requireProjectRole, type AuthenticatedRequest } from '../permissions.ts';

const router = express.Router({ mergeParams: true });

const ALLOWED_ACTIONS: AssistantAction[] = [
  'explain',
  'find_bugs',
  'improve',
  'generate_docs',
  'explain_changes',
  'detect_duplicates',
  'performance',
  'summarize_activity',
  'onboard',
  'suggest_tests',
];

router.post('/ai/assist', requireAuth, requireProjectRole('viewer'), async (req: AuthenticatedRequest, res) => {
  const action = String(req.body?.action ?? 'explain') as AssistantAction;
  const branchId = String(req.body?.branchId ?? req.project!.default_branch_id);
  const fileId = typeof req.body?.fileId === 'string' ? req.body.fileId : null;
  const customPrompt = typeof req.body?.customPrompt === 'string' ? req.body.customPrompt.slice(0, 1000) : undefined;

  if (!ALLOWED_ACTIONS.includes(action)) {
    res.status(400).json({ error: 'Invalid AI assistant action.' });
    return;
  }

  let activeFile: { path: string; content: string } | undefined;
  if (fileId) {
    activeFile = db
      .prepare('SELECT path, content FROM files WHERE id = ? AND project_id = ? AND branch_id = ? AND is_deleted = 0')
      .get(fileId, req.project!.id, branchId) as { path: string; content: string } | undefined;
  }

  const projectFiles = db
    .prepare(
      'SELECT path, language, content FROM files WHERE project_id = ? AND branch_id = ? AND is_deleted = 0 AND is_folder = 0 ORDER BY path ASC LIMIT 30'
    )
    .all(req.project!.id, branchId) as Array<{ path: string; language: string; content: string }>;

  const recentActivity = db
    .prepare(
      `SELECT u.display_name AS actor, a.summary, a.created_at AS createdAt
       FROM activity_logs a JOIN users u ON u.id = a.actor_id
       WHERE a.project_id = ?
       ORDER BY a.created_at DESC LIMIT 20`
    )
    .all(req.project!.id) as Array<{ actor: string; summary: string; createdAt: string }>;

  try {
    const result = await runRyuAssistant({
      action,
      customPrompt,
      projectName: req.project!.name,
      projectDescription: req.project!.description,
      activeFilePath: activeFile?.path,
      activeFileContent: activeFile?.content,
      projectFilesSummary: projectFiles.map((f) => ({
        path: f.path,
        language: f.language,
        snippet: f.content.slice(0, 350),
      })),
      recentActivity,
    });

    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI assistant request failed.';
    res.status(502).json({ error: message });
  }
});

export default router;
