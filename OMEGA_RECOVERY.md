# NightWatch AI — Omega Orchestration & Crash Recovery

NightWatch AI uses the **`@future-agi/omega-core`** (v1.8.3) and **`@future-agi/omega-sdk`** workflow runtime to make autonomous maintenance workflows resilient against unexpected crashes, restarts, or network interruptions.

---

## 1. Real Omega SDK Integration

`server/services/omegaMaintenanceWorkflow.ts` defines a canonical 11-stage workflow with:
- `defineWorkflow(...)`, `inputStep`, `toolStep`, `outputStep`, `defineTool`, `ToolRegistry`, and `OmegaRuntime`.
- `AgentWorkflowRunner` configured with `durability: 'sync'` and an `onCheckpoint` handler that persists every completed superstep to both:
  1. **`workflows` table** (`checkpoint_payload`, `checkpoint_reference`, `completed_stages`, `stage_history`, `omega_run_id`, `status`, `current_step`) in SQLite or PostgreSQL.
  2. **`SqliteWorkflowRunStore`** (`data/omega_runs.sqlite`, or `NIGHTWATCH_OMEGA_STORE_PATH`) for non-test daemon processes (`server/integrations/omega.ts`).

---

## 2. Cross-Process Checkpoint & Idempotency Model

When an OS crash interrupts a running worker mid-stage, internal in-memory variables (`runtimeBag`) vanish. To recover across completely separate OS processes without re-running completed external side effects, NightWatch AI persists two complementary durability structures:

1. **Serialized Omega Checkpoint (`workflows.checkpoint_payload`)**:
   - Holds `checkpoint` (`completedNodeIds`, `nextNodeIds`, `scheduledNodeIds`, `state`), `previousSteps`, `previousCheckpoints`, and `workflowInput`.
   - On restart, `recoverAndResumeMaintenanceWorkflow` invokes `runner.resume(omegaWorkflow.workflow, ..., { checkpoint, previousSteps, previousCheckpoints })`.
   - Omega skips all `completedNodeIds` and immediately resumes from the next pending node.

2. **Durable Side-Effect Ledger (`workflows.idempotency_ledger` + `operation_key`)**:
   - Tracks `branchCreated`, `branchName`, `mirrorDir`, `worktreeDir`, `tirionCompleted`, `committedSha`, `pushed`, `filesChanged`, `testsPassed`, `buildPassed`, `sonarqubeStatus`, `prNumber`, `prUrl`, `prRecordId`, and `reportId`.
   - Deterministic `operation_key = nw_pr_<sha256(repositoryId:taskId:pr).slice(0,16)>` is stored in SQLite/PostgreSQL (`UNIQUE(repository_id, operation_key)` on `pull_requests`) AND embedded as `<!-- nightwatch-operation-key:... -->` in PR bodies.
   - Before executing external side effects:
     - `delegate_tirion` skips Tirion if `ledger.tirionCompleted && ledger.pushed`.
     - `create_github_pr` checks both the local `pull_requests` table AND GitHub's open PRs via `findExistingPullRequest` before creating a PR, preventing duplicate PRs even if a crash struck right after `POST /pulls` returned before the DB commit completed.
     - `generate_report` reuses `ledger.reportId` if already persisted.

3. **Worker Recovery Detection (`worker/index.ts`)**:
   - Immediately upon startup, `startWorker()` invokes `runWorkerCycle({ recoverAllInterrupted: true })`, querying:
     `SELECT ... FROM workflows WHERE task_id IS NOT NULL AND status IN ('Running', 'Recovering')`
   - Any interrupted workflow is automatically resumed, incrementing `workflows.retry_count`, recording `resumed_from_stage`, inserting `'Recovering'` / `'Recovered'` rows in `recovery_events`, and writing `WORKFLOW_CRASH_RECOVERED` in `audit_logs`.

---

## 3. Verified Crash-Recovery Evidence

Two automated suites validate recovery:

1. **In-Process Stage Fault Recovery (`tests/integrations.real.test.ts`)**:
   - Injects a fault right at `generate_report` after PR creation, confirms `workflows.checkpoint_payload` persistence, executes `recoverAndResumeMaintenanceWorkflow`, and asserts zero duplicate PRs (`createPrCount === 1`), `reusedExistingPr === true`, updated `recovery_events`, and `MorningReport.recoveredJobs >= 1`.

2. **Real OS-Process `SIGKILL` Recovery (`tests/worker.recovery.real.test.ts`)**:
   - Spawns a standalone daemon (`tsx worker/index.ts` with `NODE_ENV=production` and `VITEST` unset) writing to a real file-backed SQLite database (`sqlite://.../nightwatch.db`), real `omega_runs.sqlite`, real bare Git remote (`origin.git`), executable Tirion CLI stub, and local GitHub HTTP server.
   - Lets Worker #1 complete stages 1–6 (`delegate_tirion`, committing & pushing the isolated branch), then kills Worker #1's process group unexpectedly with **`SIGKILL`** while `npm test` is running inside `run_verification`.
   - Asserts `exitSignal === 'SIGKILL'` (`exitCode === null`), 1 Tirion invocation on disk, and 0 PRs opened yet.
   - Spawns fresh Worker Process #2 against the same database, verifies Worker #2 automatically detects the interrupted `Running` row, resumes at `run_verification`, **does NOT re-run Tirion** (`tirion_calls.log` length stays `1`), completes `run_verification` -> `create_github_pr` (`createPrCount === 1`) -> `generate_report` -> `mark_completed`, writes `recovery_events` with `repeated_operations: []`, creates the `pr_ready` notification, and records telemetry in `worker-health.json`.
