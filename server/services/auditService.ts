import crypto from 'node:crypto';
import { getDb } from '../db/index.ts';

export async function recordAuditLog(params: {
  userId: string;
  taskId?: string | null;
  action: string;
  actor: string;
  details: Record<string, unknown> | string;
}): Promise<void> {
  const db = getDb();
  const serialized =
    typeof params.details === 'string' ? params.details : JSON.stringify(params.details);

  await db.query(
    `INSERT INTO audit_logs (id, user_id, task_id, action, actor, details, timestamp)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      crypto.randomUUID(),
      params.userId,
      params.taskId ?? null,
      params.action,
      params.actor,
      serialized,
      new Date().toISOString(),
    ],
  );
}
