import crypto from 'node:crypto';
import { getDb } from '../db/index.ts';
import { emitNightWatchEvent } from './eventBus.ts';

export type NotificationCategory =
  | 'scan_completed'
  | 'vulnerability_detected'
  | 'critical_vulnerability'
  | 'task_started'
  | 'task_completed'
  | 'agent_failed'
  | 'pr_ready'
  | 'approval_required'
  | 'crash_recovery'
  | 'sonarqube_failed'
  | 'morning_report'
  | 'system';

export async function createUserNotification(params: {
  userId: string;
  category: NotificationCategory;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
}): Promise<string | null> {
  const db = getDb();
  const settings = await db.queryOne<{
    notify_critical: number;
    notify_pr_ready: number;
    notify_morning_report: number;
    notify_scan_completed: number | null;
    notify_task_events: number | null;
    notify_agent_failed: number | null;
    notify_approval_required: number | null;
    notify_crash_recovery: number | null;
    notify_sonarqube_failed: number | null;
  }>(
    `SELECT notify_critical, notify_pr_ready, notify_morning_report,
            notify_scan_completed, notify_task_events, notify_agent_failed,
            notify_approval_required, notify_crash_recovery, notify_sonarqube_failed
     FROM user_settings WHERE user_id = $1`,
    [params.userId],
  );

  if (settings) {
    if (
      (params.category === 'critical_vulnerability' || params.category === 'vulnerability_detected') &&
      !settings.notify_critical
    ) {
      return null;
    }
    if (params.category === 'pr_ready' && !settings.notify_pr_ready) {
      return null;
    }
    if (params.category === 'morning_report' && !settings.notify_morning_report) {
      return null;
    }
    if (params.category === 'scan_completed' && settings.notify_scan_completed === 0) {
      return null;
    }
    if (
      (params.category === 'task_started' || params.category === 'task_completed') &&
      settings.notify_task_events === 0
    ) {
      return null;
    }
    if (params.category === 'agent_failed' && settings.notify_agent_failed === 0) {
      return null;
    }
    if (params.category === 'approval_required' && settings.notify_approval_required === 0) {
      return null;
    }
    if (params.category === 'crash_recovery' && settings.notify_crash_recovery === 0) {
      return null;
    }
    if (params.category === 'sonarqube_failed' && settings.notify_sonarqube_failed === 0) {
      return null;
    }
  }

  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  await db.query(
    `INSERT INTO notifications (id, user_id, channel, category, severity, title, message, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      params.userId,
      'in_app',
      params.category,
      params.severity,
      params.title,
      params.message,
      createdAt,
    ],
  );

  emitNightWatchEvent(params.userId, 'notification.created', {
    id,
    category: params.category,
    severity: params.severity,
    title: params.title,
    message: params.message,
    createdAt,
  });

  return id;
}

export async function broadcastNotificationToUsers(params: {
  category: NotificationCategory;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  roles?: Array<'ADMIN' | 'DEVELOPER' | 'VIEWER'>;
}): Promise<number> {
  const db = getDb();
  const users = await db.query<{ id: string }>(
    "SELECT id FROM users WHERE status = 'active'",
  );
  let createdCount = 0;
  for (const user of users.rows) {
    const res = await createUserNotification({
      userId: user.id,
      category: params.category,
      severity: params.severity,
      title: params.title,
      message: params.message,
    });
    if (res) createdCount++;
  }
  return createdCount;
}
