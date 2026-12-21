# NightWatch AI Build & Audit Log

This log documents factual engineering milestones, defect resolutions, and verification updates recorded in this repository.

## Phase 1 — Core Platform Architecture
- Built React + Vite + Tailwind CSS v4 frontend (`src/pages/*`, `src/components/*`) with custom chart components (`HealthScoreChart`, `SeverityDonutChart`).
- Implemented Express TypeScript server (`server.ts`, `server/app.ts`) with REST API routes across `/api/auth`, `/api/repositories`, `/api/security`, `/api/maintenance`, `/api/agents`, `/api/workflows`, `/api/pull-requests`, `/api/reports`, `/api/audit`, `/api/sonarqube`, `/api/events`, and `/api/users`.
- Implemented dual PostgreSQL (`pg`) / SQLite (`better-sqlite3`) persistence and schema migrations (`001_initial.ts`).

## Phase 2 — Real Integrations & Durable Orchestration
- Added real GitHub REST API client (`server/integrations/github.ts`), isolated git mirror/worktree workspace manager (`server/services/gitWorkspace.ts`), and protected-branch/no-auto-merge guards.
- Added real workspace scanner (`server/services/npmScanner.ts`, `server/services/scannerService.ts`) running `npm outdated --json`, `npm audit --json`, `npm test`, `npm run build`, and OSV.dev lookups.
- Integrated Tirion CLI runner (`server/integrations/tirion.ts`) with environment secret stripping and structured file-diff tracking, refusing to fabricate edits if `TIRION_EXECUTABLE_PATH` is missing.
- Implemented 11-stage Omega durable maintenance pipeline (`server/services/omegaMaintenanceWorkflow.ts`) with `002_real_integrations.ts` checkpoints and `recovery_events`.
- Integrated SonarQube (`server/integrations/sonarqube.ts`) supporting `@sonar/scan` and Quality Gate Web API enforcement prior to PR creation.
- Added authenticated SSE live event streaming (`server/services/eventBus.ts`, `server/routes/events.ts`, `src/lib/sse.ts`).

## Phase 3 — Dev Server Startup Fix
- **Defect**: `SqliteDbClient.query()` failed on `PRAGMA table_info(...)` during `002_real_integrations.ts` because `better-sqlite3` `SELECT` heuristics missed `PRAGMA`, causing duplicate column migration errors on boot.
- **Resolution**: Switched `SqliteDbClient.query()` in `server/db/index.ts` to check `stmt.reader` (`stmt.all()` vs `stmt.run()`). Verified live server startup on port 3000 (`HTTP 200` on `/` and `/api/health`).

## Phase 4 — Final Quality, Security & Worker Audit Remediations
- Hardened SSRF URL validation in `server/integrations/sonarqube.ts` (`metadata.google.internal`, `0.0.0.0`, IPv6 `::1`/`::`/`fc00:`/`fd00:`/`fe80:`/`::ffff:`, full `169.254.0.0/16`, `127.0.0.0/8`, `100.64.0.0/10`, `.internal`, `.local`).
- Hardened `validateOwnerRepo` (`server/integrations/github.ts`) against `.`/`..` segments and replaced hardcoded GitHub API URL in `server/routes/pullRequests.ts`.
- Gated external pull-request `<a href>` rendering in `src/pages/PullRequestsPage.tsx` strictly to `http:`/`https:` schemes.
- Scoped `developmentResetToken` response in `server/routes/auth.ts` strictly to test environments or local loopback preview (`APP_URL` on localhost without `SMTP_HOST`).
- Added defensive HTTP headers, `/api/auth` rate limiting, `partitioned: true` OAuth cookies, and live DB + worker telemetry probe in `server/app.ts`.
- Added single-flight concurrency locks in `scannerService.ts` (`activeRepositoryScans`) and `omegaMaintenanceWorkflow.ts` (`activeTaskWorkflows`) plus defensive JSON parsing across routes.
- Upgraded `worker/index.ts` with cycle overlap mutex, startup/periodic crash recovery of interrupted Omega workflows, policy-enforced execution, `WORKER_MAX_HOURS` graceful exit, and `data/worker-health.json` + `data/worker-metrics.log` telemetry.
- Fixed `Dockerfile` and `Dockerfile.worker` (`npm install` instead of `npm ci` without `package-lock.json`, global `tsx` installation, and `git` + headless JRE in worker image).
- Added project documentation (`README.md`, `ARCHITECTURE.md`, `BUILD_LOG.md`, `TESTS.md`, `SECURITY.md`, `DEPLOYMENT.md`, `CONTRIBUTING.md`, `LICENSE`, `walkthrough.md`).
