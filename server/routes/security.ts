import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.ts';
import { requireAuth } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import { recordAuditLog } from '../services/auditService.ts';

const router = Router();
router.use(requireAuth);

const updateStatusSchema = z.object({
  status: z.enum(['open', 'triaged', 'in_remediation', 'resolved', 'ignored']),
});

router.get('/', async (req, res, next) => {
  try {
    const severity = typeof req.query['severity'] === 'string' ? req.query['severity'].toLowerCase() : null;
    const db = getDb();

    let sql = `
      SELECT sf.*, r.full_name AS repository_name
      FROM security_findings sf
      JOIN repositories r ON r.id = sf.repository_id
      WHERE r.user_id = $1
    `;
    const params: unknown[] = [req.user!.id];

    if (severity && ['critical', 'high', 'medium', 'low'].includes(severity)) {
      sql += ' AND sf.severity = $2';
      params.push(severity);
    }

    sql += `
      ORDER BY
        CASE sf.severity
          WHEN 'critical' THEN 1
          WHEN 'high' THEN 2
          WHEN 'medium' THEN 3
          ELSE 4
        END,
        sf.detected_at DESC
    `;

    const rows = await db.query<{
      id: string;
      repository_id: string;
      repository_name: string;
      package_name: string;
      severity: string;
      advisory_id: string | null;
      title: string;
      installed_version: string;
      recommended_version: string | null;
      status: string;
      detected_at: string;
    }>(sql, params);

    res.json({
      findings: rows.rows.map((f) => ({
        id: f.id,
        repositoryId: f.repository_id,
        repositoryName: f.repository_name,
        packageName: f.package_name,
        severity: f.severity,
        advisoryId: f.advisory_id,
        title: f.title,
        installedVersion: f.installed_version,
        recommendedVersion: f.recommended_version,
        status: f.status,
        detectedAt: f.detected_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const body = updateStatusSchema.parse(req.body);
    const db = getDb();
    const existing = await db.queryOne<{ id: string; package_name: string }>(
      `SELECT sf.id, sf.package_name
       FROM security_findings sf
       JOIN repositories r ON r.id = sf.repository_id
       WHERE sf.id = $1 AND r.user_id = $2`,
      [req.params.id, req.user!.id],
    );
    if (!existing) {
      throw new AppError('Security finding not found', 404, 'NOT_FOUND');
    }

    await db.query('UPDATE security_findings SET status = $1 WHERE id = $2', [
      body.status,
      req.params.id,
    ]);

    await recordAuditLog({
      userId: req.user!.id,
      action: 'SECURITY_FINDING_UPDATED',
      actor: req.user!.email,
      details: { findingId: req.params.id, packageName: existing.package_name, status: body.status },
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
