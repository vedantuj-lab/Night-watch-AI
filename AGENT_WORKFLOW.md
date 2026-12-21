# NightWatch AI — Agent Architecture & Orchestration Workflow

NightWatch AI models autonomous software maintenance as a coordinated team of **5 specialized agents** running across an **11-stage `@future-agi/omega-core` workflow** (`server/services/omegaMaintenanceWorkflow.ts`).

---

## 1. The 5-Agent Engineering Team

Canonical agent definitions are served by `GET /api/agents` (`server/routes/agents.ts`) and tracked per task in `agent_executions` and `workflows`:

| Agent | Stage Ownership | Core Responsibility |
| --- | --- | --- |
| **1. Repository Analyst** | `receive_scan`, `analyze_findings` | Inspects manifests (`package.json`), lockfiles (`package-lock.json`, `npm-shrinkwrap.json`, detects unsupported `yarn`/`pnpm`), prepares isolated git mirrors (`ensureRepositoryClone`), and runs Gemini root-cause analysis (`investigateMaintenanceIssue`). |
| **2. Security Analyst** | `prioritize_tasks`, `check_approval` | Evaluates advisories (`npm audit --json`, Dependabot, OSV.dev), enforces the 3-tier risk policy (`evaluateRiskApprovalPolicy`), and pauses medium/high-risk tasks at the `Waiting for approval` gate until a human explicitly approves. |
| **3. Maintenance Engineer** | `delegate_tirion`, `receive_repair_result` | Creates an isolated `git worktree` (`nightwatch/fix-<taskId>`), invokes headless Tirion CLI cleanly inside workspace bounds, verifies no protected branch or outside path was touched, and commits & pushes the maintenance branch. |
| **4. Quality Inspector** | `run_verification`, `evaluate_sonarqube` | Executes `npm test` and `npm run build` in the isolated worktree and runs/evaluates the SonarQube Quality Gate (`@sonar/scan` + Compute Engine + `/api/qualitygates/project_status`). Blocks PR creation if tests fail or the Quality Gate returns `ERROR`. |
| **5. Reporter** | `create_github_pr`, `generate_report`, `mark_completed` | Re-verifies pre-PR conditions (`verifyPrePullRequestChecks`), guards against duplicate PRs via `operationKey` + `findExistingPullRequest`, opens a non-auto-merged GitHub PR, compiles the Morning Report, and records audit/notification entries. |

---

## 2. 11-Stage Durable Execution Graph

```
[workflow_input]
      │
      ▼
1. receive_scan            (Repository Analyst)
      │
      ▼
2. analyze_findings        (Repository Analyst)
      │
      ▼
3. prioritize_tasks        (Security Analyst)
      │
      ▼
4. check_approval          (Security Analyst) ──▶ [Waiting for approval if human approval required]
      │ (approved / low-risk eligible)
      ▼
5. delegate_tirion         (Maintenance Engineer) ──▶ skips if ledger.tirionCompleted && ledger.pushed
      │
      ▼
6. receive_repair_result   (Maintenance Engineer)
      │
      ▼
7. run_verification        (Quality Inspector)
      │
      ▼
8. evaluate_sonarqube      (Quality Inspector) ──▶ hard fails on Quality Gate ERROR
      │
      ▼
9. create_github_pr        (Reporter) ──▶ checks DB + GitHub open PRs before POST /pulls
      │
      ▼
10. generate_report        (Reporter) ──▶ skips if ledger.reportId already persisted
      │
      ▼
11. mark_completed         (Reporter)
      │
      ▼
[workflow_output]
```

---

## 3. Three-Tier Risk & Approval Policy (`server/services/riskPolicy.ts`)

1. **Low Risk (Eligible for Autonomous Execution)**: Minor/patch updates with `severity: 'low'`/`'medium'` inside the user's configured `riskThreshold` and no high-risk keywords. Can proceed autonomously once Tirion is available.
2. **Medium Risk (Guarded)**: Updates where `severity` or `risk_level` is `medium` above `riskThreshold: 'low'`; requires human approval via `POST /api/maintenance/:id/approve`.
3. **High Risk (Strict Human Approval Gate)**: Any issue matching `critical`/`high` severity, explicit `risk_level: 'high'`, or risk keywords (`major`, `breaking`, `auth`, `security`, `cve`, `token`, `crypto`, `password`, `database`, `migration`, `schema`, `permission`) ALWAYS elevates `effectiveRiskLevel` to `high` and requires human approval—regardless of `userSettings.riskThreshold` (`tests/integrations.real.test.ts`).

---

## 4. Pre-Pull Request Mandatory Gate (`verifyPrePullRequestChecks`)

Before `Reporter` can call `POST /repos/:owner/:repo/pulls`:
- `headBranch` is verified NOT to match `main`, `master`, or `baseBranch`.
- Automated tests (`npm test`) and build (`npm run build` unless `missing_script`) must have passed on the repaired worktree.
- SonarQube Quality Gate must NOT be `ERROR` (and must be `OK`/`WARN` when `requireSonarGatePass` is enabled).
- Maintenance branch existence and GitHub check-runs (`check-runs` API) must not report `failing`.
- Pull requests are created with `draft: false` and explicit review guidance, and NightWatch AI has zero code paths to invoke GitHub PR merge endpoints.
