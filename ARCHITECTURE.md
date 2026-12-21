# NightWatch AI — System Architecture

## 1. Two-Process Runtime Topology

NightWatch AI decouples the interactive control plane from autonomous background maintenance so web request latency never blocks long-running repository clones, test runs, or coding-agent repairs:

1. **Web Control Plane (`server.ts` -> `server/app.ts`, Port 3000)**
   - Serves the React 19 + TypeScript + Vite SPA and REST API (`/api/*`).
   - Handles account authentication (`scrypt` + per-user random salts in `users`, HMAC-SHA256 bearer hashes in `sessions`), GitHub OAuth 2.0 popup flows, AES-256-GCM secret storage (`user_settings`), manual repository scans, maintenance task approvals, SonarQube gate evaluations, Morning Report exports, in-app notifications (`/api/notifications`), audit log queries, and SSE streaming (`/api/events/stream`).
   - Exposes `GET /api/health`, probing database connectivity (`SELECT 1`) and surfacing worker telemetry from `data/worker-health.json` when available.

2. **Persistent Background Worker (`worker/index.ts`, `Dockerfile.worker`)**
   - Guards each execution tick with `isCycleRunning` to prevent overlapping cycles.
   - Executes a 5-phase maintenance loop on startup (with `recoverAllInterrupted: true`) and every `WORKER_POLL_INTERVAL_MS` interval:
     1. Resumes interrupted Omega workflows (`status IN ('Running', 'Recovering')`).
     2. Polls enabled repositories whose `scan_frequency` (`hourly`, `daily`, `weekly`) is due.
     3. Investigates newly `Detected` tasks when `auto_investigate` is enabled.
     4. Executes human-approved (`In progress`) or low-risk policy-eligible tasks through the 11-stage Omega pipeline when Tirion is available.
     5. Generates Morning Reports for users with cycle activity.
   - Writes process telemetry (CPU user/system, RSS/heap memory, DB health/latency, cycle/recovery counts) to `worker-health.json` and append-only rotated `worker-metrics.log`, supporting bounded runs via `WORKER_MAX_HOURS` and clean shutdown on `SIGINT`/`SIGTERM`.

---

## 2. Database & Migration Architecture (`server/db/`)

- **Dual Dialect Client (`server/db/index.ts`)**: Uses `pg` (`Pool`) when `DATABASE_URL` uses `postgres://` or `postgresql://`; supports `file:`/`sqlite:` URIs, filesystem SQLite paths, `:memory:` for unit tests, or defaults locally to `data/nightwatch.db` via `better-sqlite3` (`WAL` mode + `foreign_keys = ON`). Translates `$1, $2, ...` bindings cleanly between PostgreSQL and SQLite.
- **Schema Migrations**:
  - `server/db/migrations/001_initial.ts`: Creates `schema_migrations`, `users`, `sessions`, `password_reset_tokens`, `user_settings`, `repositories`, `repository_scans`, `security_findings`, `maintenance_tasks`, `agent_executions`, `workflows`, `pull_requests`, `sonarqube_analyses`, `morning_reports`, `notifications`, and `audit_logs`.
  - `server/db/migrations/002_real_integrations.ts`: Adds `recovery_events`, workflow durability columns (`task_id`, `operation_key`, `completed_stages`, `stage_history`, `checkpoint_payload`, `idempotency_ledger`, `error_info`, `resumed_from_stage`, `omega_run_id`), task execution columns (`files_changed`, `policy_decision`), repository `local_workspace_path`, PR `operation_key` unique index + `pre_pr_checks_json`, and SonarQube metrics (`project_key`, `ce_task_id`, `bugs`, `vulnerabilities`, `code_smells`, `coverage`, `duplicated_lines_density`, `metrics_json`).

---

## 3. 11-Stage Omega Orchestration (`server/services/omegaMaintenanceWorkflow.ts`)

Every workflow builds a real `@future-agi/omega-core` `defineWorkflow` graph executed by `AgentWorkflowRunner`:

1. `receive_scan` *(Repository Analyst)* — loads latest scan state and prepares/syncs repository mirror via `ensureRepositoryClone`.
2. `analyze_findings` *(Repository Analyst)* — runs Gemini root-cause analysis (`investigateMaintenanceIssue`) if no proposal exists yet.
3. `prioritize_tasks` *(Security Analyst)* — evaluates `evaluateRiskApprovalPolicy` (severity, keyword risk triggers, user threshold, human approval).
4. `check_approval` *(Security Analyst)* — pauses cleanly into `Waiting for approval` if policy requires human confirmation.
5. `delegate_tirion` *(Maintenance Engineer)* — provisions isolated `git worktree` (`createIsolatedWorktree`), checks `idempotency_ledger.tirionCompleted && pushed`, and runs headless Tirion inside the worktree.
6. `receive_repair_result` *(Maintenance Engineer)* — validates worktree confinement (`verifyWorktreeConfinement`) and commits/pushes changes (`commitAndPushBranch`).
7. `run_verification` *(Quality Inspector)* — executes `npm test` and `npm run build` inside the isolated worktree.
8. `evaluate_sonarqube` *(Quality Inspector)* — runs `@sonar/scan` / Web API evaluation (`sonarqube_analyses`), rejecting PR creation if Quality Gate is `ERROR`.
9. `create_github_pr` *(Reporter)* — runs `verifyPrePullRequestChecks`, checks DB + GitHub open PRs by `operationKey` / branch (`findExistingPullRequest`), creates a non-auto-merged PR, and emits `pr_ready` notifications.
10. `generate_report` *(Reporter)* — idempotently generates a Morning Report (`generateMorningReport`).
11. `mark_completed` *(Reporter)* — closes task/execution state and appends `OMEGA_WORKFLOW_COMPLETED` to `audit_logs`.

Cross-process checkpoints store serialized Omega checkpoints (`workflows.checkpoint_payload`), `@future-agi/omega-core` `SqliteWorkflowRunStore` run history (`omega_runs.sqlite`), and side-effect hydration fields in `workflows.idempotency_ledger` (`worktreeDir`, `mirrorDir`, `filesChanged`, `testsPassed`, `buildPassed`, `sonarqubeStatus`, `prNumber`, `prUrl`, `reportId`).

---

## 4. Security Boundaries

- **Worktree & Branch Confinement (`server/services/gitWorkspace.ts`)**: Paths resolve strictly inside `NIGHTWATCH_WORKSPACES_DIR` via `resolveConfinedPath`. `assertProtectedBranchUntouched` forbids writing to `main`, `master`, or the repository default branch.
- **Tirion Subprocess Isolation (`server/integrations/tirion.ts`)**: Executes with `shell: false`, explicit worktree `cwd`, and `buildRestrictedTirionEnv` allowlist—excluding `DATABASE_URL`, `SESSION_SECRET`, `GITHUB_TOKEN`, `SONARQUBE_TOKEN`, `GITHUB_CLIENT_SECRET`, and `OMEGA_CONFIGURATION`.
- **Network & Query Safety**: `validateSonarQubeUrl` rejects loopback, link-local cloud metadata (`169.254.0.0/16`, `metadata.google.internal`), `.internal`/`.local` suffixes, IPv6 private/ULA ranges, and RFC1918 addresses unless `ALLOW_LOCAL_SONARQUBE_TEST=1` is set in automated tests. All SQL queries use bound parameters.
