import { Router } from 'express';
import { getDb } from '../db/index.ts';
import { requireAuth } from '../middleware/auth.ts';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.query<{
      id: string;
      task_id: string | null;
      action: string;
      actor: string;
      details: string;
      timestamp: string;
    }>(
      'SELECT * FROM audit_logs WHERE user_id = $1 ORDER BY timestamp DESC LIMIT 100',
      [req.user!.id],
    );

    res.json({
      logs: rows.rows.map((l) => {
        let parsedDetails: unknown = l.details;
        try {
          parsedDetails = JSON.parse(l.details);
        } catch {
          parsedDetails = l.details;
        }
        return {
          id: l.id,
          taskId: l.task_id,
          action: l.action,
          actor: l.actor,
          details: parsedDetails,
          timestamp: l.timestamp,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
