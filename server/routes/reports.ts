import { Router } from 'express';
import { getDb } from '../db/index.ts';
import { requireAuth } from '../middleware/auth.ts';
import { AppError } from '../middleware/errorHandler.ts';
import {
  type MorningReportPayload,
  formatMorningReportMarkdown,
  generateMorningReport,
} from '../services/reportService.ts';

const router = Router();
router.use(requireAuth);

function safeParseReportData(raw: string): MorningReportPayload {
  try {
    return JSON.parse(raw) as MorningReportPayload;
  } catch {
    return {
      reportDate: new Date().toISOString().slice(0, 10),
      generatedAt: new Date().toISOString(),
      repositoriesScanned: 0,
      issuesDetected: 0,
      vulnerabilitiesDiscovered: 0,
      dependenciesUpdated: 0,
      repairsCompleted: 0,
      testsPassed: 0,
      testsFailed: 0,
      pullRequestsCreated: 0,
      failedJobs: 0,
      recoveredJobs: 0,
      sonarqubeResults: [],
      tasksRequiringAttention: [],
    };
  }
}

router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const rows = await db.query<{
      id: string;
      report_date: string;
      report_data: string;
      created_at: string;
    }>(
      'SELECT id, report_date, report_data, created_at FROM morning_reports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30',
      [req.user!.id],
    );

    res.json({
      reports: rows.rows.map((r) => ({
        id: r.id,
        reportDate: r.report_date,
        reportData: safeParseReportData(r.report_data),
        createdAt: r.created_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/generate', async (req, res, next) => {
  try {
    const report = await generateMorningReport(req.user!.id);
    res.status(201).json({ report });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/export', async (req, res, next) => {
  try {
    const format = req.query['format'] === 'markdown' ? 'markdown' : 'json';
    const db = getDb();
    const row = await db.queryOne<{
      id: string;
      report_date: string;
      report_data: string;
      created_at: string;
    }>(
      'SELECT id, report_date, report_data, created_at FROM morning_reports WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user!.id],
    );

    if (!row) {
      throw new AppError('Morning report not found', 404, 'NOT_FOUND');
    }

    const reportData = safeParseReportData(row.report_data);
    if (format === 'markdown') {
      const md = formatMorningReportMarkdown({
        reportDate: row.report_date,
        reportData,
      });
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="nightwatch-report-${row.report_date}.md"`,
      );
      res.send(md);
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="nightwatch-report-${row.report_date}.json"`,
    );
    res.json({
      id: row.id,
      createdAt: row.created_at,
      ...reportData,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
