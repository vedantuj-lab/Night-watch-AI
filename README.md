# NightWatch AI

**Your AI Engineering Team Never Sleeps.**

NightWatch AI is an autonomous software maintenance and reliability platform that continuously monitors connected GitHub repositories, identifies outdated dependencies and known CVEs, investigates root causes, delegates approved code repairs to Tirion inside isolated Git worktrees, verifies changes through automated builds/tests and SonarQube Cloud quality gates, and prepares reviewable pull requests for human sign-off—without ever merging automatically into protected branches.

---

## Core Architecture

NightWatch AI separates the interactive web control plane from autonomous background execution so the system runs reliably in cloud deployments as well as local development:

1. **Web Dashboard & REST API (`server.ts`, Port 3000)**
   - Serves the React 19 + TypeScript + Vite SPA and Express JSON API (`/api/*`).
   - Provides per-user authentication (`scrypt` salted password hashing, HMAC-SHA256 bearer sessions), GitHub OAuth 2.0 popup connection, encrypted PAT/SonarQube storage (`AES-256-GCM`), SSE live telemetry (`/api/events/stream`), in-app notifications (`/api/notifications`), and JSON/Markdown Morning Report exports.
2. **Autonomous Background Worker (`worker/index.ts`)**
   - Packaged independently via `Dockerfile.worker` (including headless JRE for SonarQube CLI scanning).
   - Recovers interrupted `@future-agi/omega-core` workflows on startup and every cycle, runs scheduled scans (`hourly`, `daily`, `weekly`), investigates detected issues, executes approved/eligible low-risk fixes with Tirion, compiles overnight Morning Reports, and persists CPU/memory/DB health telemetry to `worker-health.json` and `worker-metrics.log`.

---

## Key Features

- **Real Dependency & Security Scanning**: Runs real `npm outdated --json`, `npm audit --json`, `npm test`, `npm run build`, GitHub Dependabot alerts, and OSV.dev advisory lookups with strict timeouts and malformed JSON/missing lockfile/unsupported package manager handling.
- **5-Agent Engineering Team**:
  1. **Repository Analyst** — dependency manifests, lockfiles, and build/test checks
  2. **Security Analyst** — vulnerability triage, 3-tier risk classification, and human approval gating
  3. **Maintenance Engineer** — isolated Git worktree setup and sandboxed Tirion execution (`--prompt --prompt-permission-mode fail-on-ask --access workspace`)
  4. **Quality Inspector** — automated test/build re-verification and SonarQube Cloud (`@sonar/scan` + Web API) Quality Gate enforcement
  5. **Reporter** — duplicate-safe GitHub Pull Request creation and daily/overnight Morning Reports
- **Zero Auto-Merge & Branch Safety**: Protected branches (`main`, `master`, and repository default branch) are never modified directly, high-risk changes always require explicit human approval, and PRs are never merged automatically.
- **Durable Omega Orchestration & Crash Recovery**: Uses `@future-agi/omega-core` `AgentWorkflowRunner` (`run()` / `resume()`) backed by persistent checkpoints, an `idempotency_ledger`, `operation_key` PR deduplication, and `recovery_events` logging. Proven against real OS-process `SIGKILL` termination (`tests/worker.recovery.real.test.ts`).
- **Deterministic Health Score**: Transparent weighted score across dependency freshness, security findings, test/build verification, SonarQube quality gate, and unresolved maintenance load (`Insufficient data` before the first completed scan).

---

## Documentation Index

| Document | Scope |
| --- | --- |
| [`FINAL_COMPLETION_AUDIT.md`](./FINAL_COMPLETION_AUDIT.md) | Evidence-based completion audit across frontend, backend, DB, integrations, worker, and tests |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Control plane, worker daemon, database schema, 11-stage Omega pipeline, and isolation boundaries |
| [`SETUP.md`](./SETUP.md) | Step-by-step installation, database setup, web server, and worker startup |
| [`ENVIRONMENT_VARIABLES.md`](./ENVIRONMENT_VARIABLES.md) | Complete environment variable reference, defaults, and secret handling |
| [`AGENT_WORKFLOW.md`](./AGENT_WORKFLOW.md) | 5-agent team roles, 11-stage orchestration pipeline, 3-tier risk policy, and PR gates |
| [`OMEGA_RECOVERY.md`](./OMEGA_RECOVERY.md) | `@future-agi/omega-core` checkpoints, `idempotency_ledger`, and OS-process `SIGKILL` recovery proof |
| [`TIRION_INTEGRATION.md`](./TIRION_INTEGRATION.md) | Headless Tirion CLI flags, worktree sandboxing, and scrubbed subprocess environment |
| [`SONARQUBE_SETUP.md`](./SONARQUBE_SETUP.md) | SonarQube Cloud project onboarding, `@sonar/scan`, Compute Engine polling, and gate rules |
| [`SECURITY.md`](./SECURITY.md) | Security architecture, session/encryption controls, SSRF/path guards, and audit status |
| [`TESTING.md`](./TESTING.md) | Test suites (`vitest`), `npm run lint`, `npm run build`, and multi-process recovery verification |
| [`DEPLOYMENT.md`](./DEPLOYMENT.md) | Container builds (`Dockerfile`, `Dockerfile.worker`), PostgreSQL, and 6-hour soak configuration |
| [`SUBMISSION_CHECKLIST.md`](./SUBMISSION_CHECKLIST.md) | Honest status against Night Shift 2026 rules and remaining operator submission steps |

---

## Quick Start

```bash
npm install
cp .env.example .env

# Run web dashboard & REST API (http://localhost:3000)
npm run dev

# In a second terminal, run the autonomous background worker
npm run worker

# Verify types, production bundle, and automated tests (including OS-process SIGKILL test)
npm run lint
npm run build
npm test
```

## Known Container & Runtime Boundaries

- **Ecosystem scope**: Repository scanning currently targets Node.js/npm repositories (`package.json`). Projects using `yarn.lock`, `pnpm-lock.yaml`, or non-Node toolchains are flagged explicitly as unsupported rather than mis-scanned.
- **External worker prerequisites**: Autonomous code repairs require an executable `tirion` binary (`TIRION_EXECUTABLE_PATH` or `tirion` on `PATH`), and full static analysis uploads require Java (JRE) plus `SONARQUBE_URL` / `SONARQUBE_TOKEN`. When omitted, NightWatch AI surfaces clear unconfigured/unavailable states without fabricating repairs or quality gate passes.
- **Process-local SSE & Auth rate limit**: SSE subscribers (`server/services/eventBus.ts`) and `/api/auth` rate-limit buckets are stored in memory per API instance; multi-instance horizontal scaling requires sticky sessions or an external pub/sub adapter.

## License

Licensed under the [Apache License, Version 2.0](./LICENSE).
