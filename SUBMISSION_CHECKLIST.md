# NightWatch AI — Hackathon Submission Checklist (Night Shift 2026)

Reference rules: `https://www.wemakedevs.org/hackathons/nightshift/rules`

---

## 1. Platform & Technical Requirements Checklist

| # | Requirement | Status | Evidence / Notes |
| --- | --- | --- | --- |
| 1 | Built using Tirion & Omega | **VERIFIED IN CODE** | Real `@future-agi/omega-core` (v1.8.3) `AgentWorkflowRunner` + `SqliteWorkflowRunStore`; real headless Tirion CLI integration (`--prompt --prompt-permission-mode fail-on-ask --access workspace`) with scrubbed env & worktree confinement. *Container lacks pre-installed `tirion` CLI binary—verified via executable stub and real `worker.recovery.real.test.ts` daemon.* |
| 2 | Uses SonarQube Cloud for code verification | **VERIFIED IN CODE** | `@sonar/scan` invocation, Compute Engine polling, Web API quality gate & measures retrieval, PR hard-block when gate fails (`ERROR`), SSRF protections, `Dockerfile.worker` ships JRE. *Live SonarQube Cloud project scan requires `SONARQUBE_URL` / `SONARQUBE_TOKEN` / `projectKey` configured by submitter.* |
| 3 | Agentic architecture & multi-agent coordination | **VERIFIED** | 5 distinct specialized agents (`Repository Analyst`, `Security Analyst`, `Maintenance Engineer`, `Quality Inspector`, `Reporter`) orchestrated across 11 durable Omega stages (`AGENT_WORKFLOW.md`). |
| 4 | Crash recovery / pull-the-plug durability | **VERIFIED** | Proven via both in-process fault injection (`tests/integrations.real.test.ts`) AND independent OS-process `SIGKILL` recovery (`tests/worker.recovery.real.test.ts`)—zero repeated Tirion executions, zero duplicate PRs, audit + `recovery_events` persistence (`OMEGA_RECOVERY.md`). |
| 5 | Protected branch & zero auto-merge safety | **VERIFIED** | `assertProtectedBranchUntouched`, worktree isolation on `nightwatch/fix-*`, 3-tier human approval gate for high-risk tasks, zero PR merge API calls anywhere in codebase. |
| 6 | Automated build, lint, and test verification | **VERIFIED** | `npm run lint` (`tsc --noEmit`), `npm run build` (`vite build`), and all 6 test files (17 tests) pass under `npm test`. |
| 7 | Complete documentation suite | **VERIFIED** | All 13 core markdown guides plus `LICENSE` and `TESTS.md` aligned with exact implementation. |

---

## 2. External Submission Deliverables (Operator Actions Required Before Final Submission)

These steps occur outside the local container sandbox and must be completed by the project team prior to hackathon deadline:

1. **[ ] Public GitHub Repository**: Push the codebase cleanly (ensure `.env`, `data/`, and any secrets remain excluded per `.gitignore`).
2. **[ ] Configure Live Secrets in Cloud Environment**: Populate `DATABASE_URL` (PostgreSQL), `SESSION_SECRET`, `APP_URL`, `GEMINI_API_KEY`, `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` / `GITHUB_TOKEN`, `SONARQUBE_URL=https://sonarcloud.io`, `SONARQUBE_TOKEN`, `SONARQUBE_ORGANIZATION`, and install `@tirioncode/tirion` inside `Dockerfile.worker`.
3. **[ ] Deploy & Run 6-Hour Autonomous Worker Soak**: Deploy web control plane (`Dockerfile`) + worker (`Dockerfile.worker`) with `WORKER_MAX_HOURS=6`, capturing `worker-health.json` / `worker-metrics.log` telemetry as proof of sustained continuous execution.
4. **[ ] Capture Live SonarQube Cloud Scan Link**: Run a maintenance workflow against a real GitHub repository configured on SonarQube Cloud and save the public/project Quality Gate link.
5. **[ ] Capture Dashboard Screenshots**: Capture clean UI screenshots (Overview, Repositories, Security Centre, Maintenance Tasks, Agent Activity, Pull Requests, Morning Reports, Notifications).
6. **[ ] Record Demo Video (≤ 3 minutes)**: Show repository scan, task investigation/approval, agent pipeline + live `SIGKILL` recovery or checkpoint replay, SonarQube gate check, and resulting non-auto-merged GitHub PR + Morning Report.
7. **[ ] Submit Official Hackathon Form & Feedback Survey**: Submit all links (GitHub repo, SonarQube Cloud link, Demo video, and completed feedback form) on the official hackathon portal.
