# NightWatch AI — Test Documentation

Automated verification uses **Vitest** (`vitest.config.ts`) and **Supertest** against isolated in-memory SQLite databases, temporary bare Git repositories, and local HTTP mock servers for GitHub and SonarQube.

## Running Tests

```bash
# Run the full test suite once
npm test

# TypeScript static type check
npm run lint

# Frontend production bundle verification
npm run build
```

## Test Suites

1. **`tests/api.auth.test.ts` — Authentication & Input Security Controls**
   - Blocks unauthenticated access to protected `/api/overview` (`401`).
   - Verifies user registration stores salted `scrypt` hashes (never plaintext passwords), authenticates `/api/auth/me`, invalidates sessions on `/api/auth/logout`, and rejects revoked tokens.
   - Verifies SSRF blocking across metadata (`169.254.169.254`, `metadata.google.internal`), loopback (`127.0.0.1`, `[::1]`), unspecified (`0.0.0.0`), and repository slug traversal validation (`validateOwnerRepo`).

2. **`tests/api.workflow.test.ts` — Multi-User Isolation, Approvals, Notifications, Reports & Audit Logs**
   - Creates a maintenance task as User A and confirms cross-tenant isolation (`404` when User B attempts approval).
   - Approves the task as User A, generates a Morning Report, exports Markdown (`# NightWatch AI Morning Report`), and verifies audit trail entries (`MAINTENANCE_TASK_CREATED`, `TASK_APPROVED_BY_HUMAN`, `MORNING_REPORT_GENERATED`).
   - Verifies in-app notifications (`GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`), `notifyMorningReport` preference opt-out, and `PATCH /api/repositories/:id` / `outdatedPackages` persistence.

3. **`tests/healthScore.test.ts` — Deterministic Health Score Engine**
   - Verifies `insufficient_data` status (`overallScore: null`) when no completed scan exists.
   - Verifies weighted deterministic scoring and human-readable delta explanations when metrics improve across scans.

4. **`tests/frontend.test.tsx` — Server-Side React Rendering Checks**
   - Verifies `LandingPage` renders key hero copy and the `Zero auto-merge policy` guarantee.
   - Verifies `HealthScoreBreakdown` renders `Insufficient data` when uncomputed.

5. **`tests/integrations.real.test.ts` — Real Integrations, Sandboxing, Quality Gates, Recovery & Worker Durability**
   - Verifies protected-branch write refusal, workspace path traversal confinement, remote branch pre-checks, and duplicate PR idempotency (`operationKey` + `head`).
   - Runs `runRepositoryScan` and `runNpmWorkspaceScan` on temporary seeded Git fixtures (`npm test`, `npm run build`, missing `package.json`, invalid JSON, `yarn.lock` rejection).
   - Verifies Tirion environment secret stripping (confirms `GITHUB_TOKEN`, `SONARQUBE_TOKEN`, `SESSION_SECRET` are absent inside child process) and honest unavailability when binary is missing.
   - Enforces the 3-tier risk approval policy so high-risk issues always require human approval regardless of threshold settings.
   - Simulates a mid-workflow crash (`SIMULATED_CRASH`) after PR creation, verifies durable database checkpointing, executes `recoverAndResumeMaintenanceWorkflow`, and asserts zero duplicate PRs plus Morning Report/API recovery metrics.
   - Blocks PR creation when SonarQube Quality Gate returns `ERROR`.
   - Verifies all 5 specialized agents and authenticated SSE streaming over a real HTTP socket.
   - Verifies `runWorkerCycle` recovers interrupted workflows, tracks CPU/memory/DB health telemetry, and updates `WorkerTelemetrySnapshot`.

6. **`tests/worker.recovery.real.test.ts` — OS-Process `SIGKILL` Worker Crash Recovery**
   - Spawns a standalone worker OS process (`tsx worker/index.ts`, `NODE_ENV=production`) backed by file SQLite, `omega_runs.sqlite`, a seeded bare Git repo, an executable Tirion CLI stub, and a local HTTP GitHub mock server.
   - Terminates Worker #1 unexpectedly with `SIGKILL` mid-workflow after `delegate_tirion` and `receive_repair_result` complete, then boots Worker #2 to confirm automatic discovery and resumption with 1 total Tirion execution and 1 Pull Request created.
