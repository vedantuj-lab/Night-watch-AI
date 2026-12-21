# NightWatch AI — Testing & Verification Guide

NightWatch AI uses **Vitest** (`vitest.config.ts`), **Supertest**, TypeScript (`tsc --noEmit`), and Vite (`vite build`) to verify authentication, cross-user tenant isolation, security guardrails, real Git/npm operations, SonarQube quality gate enforcement, SSE streaming, and real OS-process worker crash recovery.

---

## 1. Commands

```bash
# Run all 6 automated test suites (17 tests)
npm test

# TypeScript static type validation
npm run lint

# Vite production frontend build verification
npm run build
```

---

## 2. Automated Test Suites

1. **`tests/api.auth.test.ts` — Auth, Session Security & Input Validation (3 tests)**
   - Rejects unauthenticated `/api/overview` access (`401`).
   - Registers a user, verifies salted `scrypt` password hash storage, verifies `/api/auth/me`, logs out (`/api/auth/logout`), and confirms revoked token rejection.
   - Verifies SSRF blocking on `validateSonarQubeUrl` (`169.254.169.254`, `metadata.google.internal`, `127.0.0.1`, `[::1]`, `0.0.0.0`) and path traversal blocking in `validateOwnerRepo`.

2. **`tests/api.workflow.test.ts` — Tenant Isolation, Tasks, Notifications, Reports & Audit Trail (1 test, multi-step)**
   - Creates a task as User A and verifies cross-tenant isolation (`404` when User B attempts approval).
   - Approves task, generates Morning Report, exports Markdown (`# NightWatch AI Morning Report`), and verifies `audit_logs` entries.
   - Verifies in-app notifications (`GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`), enforces `notifyMorningReport: false` opt-out, and validates `PATCH /api/repositories/:id` + `outdatedPackages` on `GET /api/repositories`.

3. **`tests/healthScore.test.ts` — Deterministic Health Score Calculation (2 tests)**
   - Confirms `insufficient_data` (`overallScore: null`) when no completed scan exists.
   - Confirms weighted deterministic scoring and human-readable score delta messages across scans.

4. **`tests/frontend.test.tsx` — React Server-Side Render Verification (2 tests)**
   - Confirms `LandingPage` renders headline content and the `Zero auto-merge policy` guarantee.
   - Confirms `HealthScoreBreakdown` renders `Insufficient data` when metrics are uncomputed.

5. **`tests/integrations.real.test.ts` — Integrations, Sandboxing, Quality Gates & In-Process Crash Recovery (8 tests)**
   - Protected-branch guards, workspace traversal confinement, remote branch pre-checks, and duplicate PR idempotency (`operationKey` + `head`).
   - Real `npm outdated --json`, `npm audit --json`, `npm test`, and `npm run build` via `runRepositoryScan` and `runNpmWorkspaceScan` (including missing `package.json`, invalid JSON, and `yarn.lock` unsupported error handling).
   - Tirion sandbox environment scrubbing (confirms `GITHUB_TOKEN`, `SONARQUBE_TOKEN`, `SESSION_SECRET` are absent in child process) and honest unavailability when executable is missing.
   - 3-tier risk approval policy forcing human approval for high-risk/breaking/CVE tasks regardless of user threshold.
   - Mid-workflow fault recovery (`recoverAndResumeMaintenanceWorkflow`) with zero duplicate PRs and updated Morning Report stats.
   - SonarQube Quality Gate `ERROR` blocking PR creation.
   - 5-agent registry (`GET /api/agents`) and live HTTP socket SSE event streaming (`/api/events/stream`).
   - `runWorkerCycle` recovery + `WorkerTelemetrySnapshot` + `/api/health` DB latency probe.

6. **`tests/worker.recovery.real.test.ts` — Genuine OS-Process `SIGKILL` Crash Recovery (1 end-to-end multi-process test)**
   - Uses real file-backed SQLite (`DATABASE_URL=sqlite://<tmp>/nightwatch.db`), real `omega_runs.sqlite`, real bare Git remote (`origin.git`), executable Tirion CLI stub logging OS invocations, and local HTTP GitHub mock server.
   - Spawns Worker Process #1 (`tsx worker/index.ts` with `NODE_ENV=production` and `VITEST` unset), waits for stages 1–6 (`delegate_tirion`, `receive_repair_result`) to complete and push the isolated branch, then terminates Worker #1 with **`SIGKILL`** while `npm test` runs in Stage 7.
   - Spawns fresh Worker Process #2, confirms automatic discovery and checkpoint resumption from `run_verification` -> `create_github_pr` -> `generate_report` -> `mark_completed` with **exactly 1 Tirion invocation**, **1 PR created**, `recovery_events` with `repeated_operations: []`, `pr_ready` notification, `WORKFLOW_CRASH_RECOVERED` audit entry, and `worker-health.json` telemetry.
