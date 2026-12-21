# NightWatch AI — Setup Guide

## 1. Prerequisites

- **Node.js**: 22.x LTS (recommended; matches Docker images)
- **npm**: Included with Node.js (used for package installation and repository scanning)
- **git**: Required for cloning mirrors and creating isolated maintenance worktrees
- **Optional Runtime Dependencies**:
  - **PostgreSQL 15+**: For production persistence (local setup uses embedded SQLite automatically)
  - **Tirion CLI (`@tirioncode/tirion`)**: Required by the worker only when executing autonomous code fixes (`delegate_tirion`)
  - **Java JRE 17+ (`default-jre-headless`)**: Required only when running `@sonar/scan` locally against SonarQube Cloud

---

## 2. Local Installation

```bash
# 1. Install dependencies
npm install

# 2. Initialize environment file
cp .env.example .env
```

Edit `.env` to provide at least `SESSION_SECRET` (recommended for persistent encrypted tokens across restarts) and your external integration keys (`GITHUB_TOKEN` or GitHub OAuth credentials, `SONARQUBE_URL` / `SONARQUBE_TOKEN`, `GEMINI_API_KEY`). See [`ENVIRONMENT_VARIABLES.md`](./ENVIRONMENT_VARIABLES.md) for every supported variable.

---

## 3. Database Initialization

Migrations in `server/db/migrations/001_initial.ts` and `002_real_integrations.ts` run automatically and idempotently whenever `server.ts` or `worker/index.ts` boots:

- **SQLite (Default Local Mode)**: Leave `DATABASE_URL` empty (or set `DATABASE_URL=sqlite://./data/nightwatch.db`). SQLite uses WAL mode so the web API (`server.ts`) and background worker (`worker/index.ts`) can read and write concurrently.
- **PostgreSQL (Production Mode)**: Set `DATABASE_URL=postgresql://user:password@host:5432/nightwatch` in both the web and worker environments before starting either process.

---

## 4. Running the Web Server & Background Worker

Start both processes during local development or full-system testing:

```bash
# Terminal 1 — Control Plane Web UI & REST API (Port 3000)
npm run dev

# Terminal 2 — Autonomous Background Worker & Omega Recovery Daemon
npm run worker
```

Open `http://localhost:3000` in your browser:
1. Create an account on the sign-up tab.
2. Open **Settings & Audit Trail** to store your GitHub PAT (or connect GitHub OAuth if `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` are configured) and SonarQube Cloud settings.
3. Open **Repositories** to connect a GitHub repository (or register a local bare/cloned Git path via API in integration testing), configure scan schedule (`hourly`, `daily`, `weekly`, `manual`), and trigger **Run Scan**.

---

## 5. Connecting Tirion & SonarQube Cloud Locally

- **Tirion CLI**:
  Install `@tirioncode/tirion` globally or mount the compiled binary and export `TIRION_EXECUTABLE_PATH=/path/to/tirion`. Confirm detection under **Settings -> Server Environment Capabilities -> Tirion Executable**.
- **SonarQube Cloud**:
  Follow [`SONARQUBE_SETUP.md`](./SONARQUBE_SETUP.md) to configure `SONARQUBE_URL=https://sonarcloud.io`, `SONARQUBE_TOKEN`, `SONARQUBE_ORGANIZATION`, and set a project key on each repository under **Repositories -> Configure Repo**.

---

## 6. Verification Commands

```bash
npm run lint   # TypeScript verification (tsc --noEmit)
npm run build  # Vite frontend production bundle (dist/)
npm test       # Full Vitest suite including multi-process SIGKILL crash recovery
```
