# NightWatch AI

**Your AI Engineering Team Never Sleeps.**

NightWatch AI is an autonomous, full-stack software maintenance and reliability platform designed for continuous repository health, automated dependency updates, vulnerability remediation, and quality gate enforcement. 

It acts as an autonomous 5-agent engineering team that continuously monitors connected GitHub repositories, triages security risks, delegates approved code repairs to **Tirion** inside isolated Git worktrees, orchestrates stateful workflows using **Omega**, verifies code quality through automated builds/tests and **SonarQube Cloud** quality gates, and opens reviewable pull requests for human approval — without ever auto-merging into protected branches.

---

## 🚀 Key Solution Highlights & Features

### 1. Complete Authentication & Persistent Session Management
- **Single Entry Point**: Unified, secure authentication at `/api/auth/login` and `/api/auth/register` with Zod validation.
- **Scrypt Password Hashing**: Passwords hashed with `scrypt` and unique 16-byte salt (`hashPassword`). Plaintext passwords are never stored.
- **Persistent Auth**: Session tokens stored securely in `localStorage` (`nw_token`) and HTTP cookies (`nw_session`). Automatic session recovery on reload via `/api/auth/me`.
- **Active Session Control**: Real-time session listing (`GET /api/users/sessions`), individual session revocation (`DELETE /api/users/sessions/:id`), and "Logout from other sessions" (`POST /api/users/sessions/revoke-others`).

### 2. 3-Tier Role-Based Access Control (RBAC)
Strict backend enforcement via `requireRole` middleware and frontend UI role-awareness:
- **`ADMIN`**: Complete application access, user directory management, integration settings, repository connect/disconnect, and audit logs.
- **`DEVELOPER`**: Assigned repository views, scan triggers, maintenance task creation, workflow execution, Tirion repairs, and pull request approvals.
- **`VIEWER`**: Read-only access to dashboards, security reports, maintenance history, agent execution logs, and audit records.

### 3. User Directory & Management (`UserManagementPage.tsx`)
- Search by name/email, role filtering (`ADMIN`, `DEVELOPER`, `VIEWER`), and account status (`Active`, `Deactivated`).
- "Add User" modal with initial role assignment.
- **Last Administrator Protection**: Both backend and frontend strictly block deactivating or deleting the last active administrator.
- User audit activity drawer.

### 4. First-Time User Onboarding Wizard (`OnboardingWizard.tsx`)
- Interactive 8-step wizard guiding new users through Account Setup, GitHub Connection, Repository Authorization, Tirion Verification, Omega Runtime, SonarQube Cloud, Initial Scan, and Briefing Report.
- Real verification status checks with skip functionality.

### 5. Event-Driven Real-Time Notifications
- Live notification drawer backed by Server-Sent Events (SSE) across 9 event triggers:
  1. `scan_completed`
  2. `vulnerability_detected`
  3. `critical_vulnerability`
  4. `task_started`
  5. `task_completed`
  6. `agent_failed`
  7. `pr_ready`
  8. `approval_required`
  9. `crash_recovery` / `sonarqube_failed`

### 6. 5-Agent Engineering Team Architecture
1. **Repository Analyst** — Dependency manifests, lockfiles, and test/build checks.
2. **Security Analyst** — Vulnerability triage, 3-tier risk policy classification, and human approval gating.
3. **Maintenance Engineer** — Isolated Git worktree setup and sandboxed Tirion CLI execution (`--prompt --prompt-permission-mode fail-on-ask --access workspace`).
4. **Quality Inspector** — Automated test/build re-verification and SonarQube Cloud Quality Gate enforcement.
5. **Reporter** — Duplicate-safe GitHub Pull Request creation and overnight Morning Reports.

### 7. Durable Omega Orchestration & SIGKILL Crash Recovery
- Uses `@future-agi/omega-core` `AgentWorkflowRunner` backed by persistent SQLite checkpoints, an `idempotency_ledger`, `operation_key` PR deduplication, and `recovery_events` logging.
- **Proven Crash Recovery**: Verified against real OS-process `SIGKILL` process termination (`tests/worker.recovery.real.test.ts`).

---

## 📚 Documentation Index

| Document | Scope & Purpose |
| :--- | :--- |
| [`SUBMISSION_READINESS.md`](./SUBMISSION_READINESS.md) | Official Hackathon Submission Readiness Audit across all 14 rules |
| [`DEMO_SCRIPT.md`](./DEMO_SCRIPT.md) | 3-minute video presentation script with exact timestamps and narration |
| [`FINAL_USER_EXPERIENCE_REPORT.md`](./FINAL_USER_EXPERIENCE_REPORT.md) | Complete user experience, auth, RBAC, and security report |
| [`submission/evidence/EVIDENCE_CHECKLIST.md`](./submission/evidence/EVIDENCE_CHECKLIST.md) | Evidence collection checklist and test log artifacts |
| [`FINAL_COMPLETION_AUDIT.md`](./FINAL_COMPLETION_AUDIT.md) | Technical completion audit across frontend, backend, DB, and worker |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Control plane, worker daemon, database schema, and 11-stage pipeline |
| [`SETUP.md`](./SETUP.md) | Step-by-step installation, database configuration, web server, and worker setup |
| [`ENVIRONMENT_VARIABLES.md`](./ENVIRONMENT_VARIABLES.md) | Environment variable reference, defaults, and secret encryption |
| [`AGENT_WORKFLOW.md`](./AGENT_WORKFLOW.md) | 5-agent team roles, 11-stage pipeline, 3-tier risk policy, and PR gates |
| [`OMEGA_RECOVERY.md`](./OMEGA_RECOVERY.md) | Omega checkpoints, idempotency ledger, and OS SIGKILL crash recovery proof |
| [`TIRION_INTEGRATION.md`](./TIRION_INTEGRATION.md) | Tirion CLI flags, worktree sandboxing, and scrubbed subprocess env |
| [`SONARQUBE_SETUP.md`](./SONARQUBE_SETUP.md) | SonarQube Cloud onboarding, `@sonar/scan`, and gate enforcement |
| [`SECURITY.md`](./SECURITY.md) | Security architecture, session controls, AES-256-GCM encryption, and CSRF rules |
| [`TESTING.md`](./TESTING.md) | Test suite breakdown, `vitest`, `npm run lint`, and build verification |
| [`DEPLOYMENT.md`](./DEPLOYMENT.md) | Container builds (`Dockerfile`, `Dockerfile.worker`), PostgreSQL, and soak tuning |

---

## 🛠️ Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables (optional, defaults provided in code)
cp .env.example .env

# 3. Run Web Control Plane & Dashboard (http://localhost:3000)
npm run dev

# 4. In a second terminal, run the Autonomous Background Worker Daemon
npm run worker

# 5. Run Type Checks, Production Build, and Test Suite
npm run lint
npm run build
npm test
```

---

## 🧪 Test Suite & Verification Results

NightWatch AI features a 100% automated test pass rate across 6 test suites:

```bash
npm run lint    # tsc --noEmit — 0 Errors
npm run build   # vite build — SUCCESS
npm test        # vitest run — 17/17 Passed (100%)
```

- **`tests/healthScore.test.ts`** — Deterministic health score computation (2/2 passed)
- **`tests/frontend.test.tsx`** — React SSR & Component render checks (2/2 passed)
- **`tests/api.auth.test.ts`** — Registration, login, logout, and bearer session auth (3/3 passed)
- **`tests/api.workflow.test.ts`** — Maintenance tasks, cross-user isolation, & report exports (1/1 passed)
- **`tests/integrations.real.test.ts`** — Real npm scanner, Tirion sandboxing, SonarQube gates, & worker cycles (8/8 passed)
- **`tests/worker.recovery.real.test.ts`** — Real OS-process SIGKILL worker crash recovery (1/1 passed)

---

## 📄 License

Licensed under the [Apache License, Version 2.0](./LICENSE).
