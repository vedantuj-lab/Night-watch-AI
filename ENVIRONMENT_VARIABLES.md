# NightWatch AI — Environment Variables

Every variable below is consumed directly by `server.ts`, `server/*`, or `worker/index.ts`. Secrets must only be configured via server-side environment variables or encrypted user settings—never exposed in frontend `VITE_*` variables or committed to Git.

---

## Core Application & Persistence

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | HTTP port bound by `server.ts`. |
| `APP_URL` | Recommended | `http://localhost:3000` | Public origin URL used to construct GitHub OAuth callback URIs (`<APP_URL>/auth/callback`) and expected browser origins. |
| `NODE_ENV` | Recommended | `development` | Set to `production` in deployed containers; controls cookie/rate-limit behavior. |
| `DATABASE_URL` | No | `data/nightwatch.db` (SQLite) | Supports `postgresql://...`, `postgres://...`, `sqlite://...`, `file://...`, or `:memory:` (tests). |
| `SESSION_SECRET` | Yes (prod) | Auto-generated in-memory | Signing secret for session token HMACs and AES-256-GCM encryption key derivation for stored PATs/Sonar tokens. Must match across web and worker processes. |

---

## GitHub Integration

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `GITHUB_CLIENT_ID` | Optional | — | GitHub OAuth App Client ID for popup user authorization. |
| `GITHUB_CLIENT_SECRET` | Optional | — | GitHub OAuth App Client Secret exchanged server-side at `/auth/callback`. |
| `GITHUB_TOKEN` | Optional | — | Server-level Personal Access Token fallback when user-level encrypted PAT or OAuth session token is absent. |

---

## AI Agents & Orchestration

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Optional | — | Server-side Gemini API key (`@google/genai`) used by `investigateMaintenanceIssue` for root-cause analysis and validation planning. |
| `TIRION_EXECUTABLE_PATH` | Optional | Auto-detect `tirion` on `PATH` | Explicit path to the Tirion CLI binary executed inside isolated git worktrees. Also supports optional `TIRION_API_KEY`, `TIRION_MODEL`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` forwarded into Tirion's allowlisted environment. |
| `OMEGA_CONFIGURATION` | Optional | Embedded `@future-agi/omega-core` SDK | Optional external Omega cluster metadata string; when unset, embedded `@future-agi/omega-core` durable SQLite + DB checkpointing remains active. |
| `NIGHTWATCH_WORKSPACES_DIR` | No | `data/workspaces` | Root directory confining cloned Git mirrors and temporary maintenance worktrees. |
| `NIGHTWATCH_OMEGA_STORE_PATH` | No | `data/omega_runs.sqlite` | Override file path for `@future-agi/omega-core` `SqliteWorkflowRunStore` run snapshots. |

---

## SonarQube Cloud Integration

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `SONARQUBE_URL` | Optional | — | Server-level SonarQube URL (e.g., `https://sonarcloud.io`). Must pass SSRF validation (`validateSonarQubeUrl`). |
| `SONARQUBE_TOKEN` | Optional | — | Server-level SonarQube authentication token (forwarded over HTTPS Basic Auth cleanly). |
| `SONARQUBE_ORGANIZATION` | Optional | — | SonarQube Cloud organization key passed as `sonar.organization` to `@sonar/scan`. |

---

## Background Worker Tuning

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `WORKER_POLL_INTERVAL_MS` | No | `300000` (5 min; floor `15000`) | Interval between autonomous background worker cycles. |
| `WORKER_STALE_WORKFLOW_MS` | No | `90000` (90s) | Age threshold before an in-progress `Running`/`Recovering` workflow is considered orphaned mid-cycle (`recoverAllInterrupted: true` overrides on boot). |
| `WORKER_MAX_HOURS` | No | `0` (unlimited) | Optional positive hour cap for bounded soak runs (e.g., `WORKER_MAX_HOURS=6`); shuts down gracefully when reached. |
| `WORKER_AUTOSTART` | No | Enabled | Set to `false` to import `worker/index.ts` utilities without launching the background loop. |
| `NIGHTWATCH_WORKER_DATA_DIR` | No | `data` | Directory where `worker-health.json` and `worker-metrics.log` are written. |

---

## Automated Test Harness Controls (Test Environments Only)

| Variable | Scope | Description |
| --- | --- | --- |
| `ALLOW_LOCAL_SONARQUBE_TEST` | Test-only (`1`) | Permits loopback `127.0.0.1` / `localhost` SonarQube URLs only when `NODE_ENV=test` or `VITEST` is active. |
| `ALLOW_LOCAL_GITHUB_TEST` | Test-only (`1`) | Permits loopback `127.0.0.1` / `localhost` `GITHUB_API_BASE_URL` overrides during isolated multi-process worker integration tests. |
| `GITHUB_API_BASE_URL` | Test-only | Overrides `https://api.github.com` only in test mode or loopback test harness runs. |
