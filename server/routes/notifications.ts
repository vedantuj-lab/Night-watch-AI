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
      channel: string;
      severity: string;
      title: string;
      message: string;
      read_at: string | null;
      created_at: string;
    }>(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50',
      [req.user!.id],
    );

    const mapped = rows.rows.map((n) => ({
      id: n.id,
      channel: n.channel,
      severity: n.severity,
      title: n.title,
      message: n.message,
      readAt: n.read_at,
      createdAt: n.created_at,
    }));

    res.json({
      notifications: mapped,
      unreadCount: mapped.filter((n) => !n.readAt).length,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/read-all', async (req, res, next) => {
  try {
    const db = getDb();
    await db.query(
      'UPDATE notifications SET read_at = $1 WHERE user_id = $2 AND read_at IS NULL',
      [new Date().toISOString(), req.user!.id],
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/read', async (req, res, next) => {
  try {
    const db = getDb();
    await db.query(
      'UPDATE notifications SET read_at = $1 WHERE id = $2 AND user_id = $3',
      [new Date().toISOString(), req.params.id, req.user!.id],
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
