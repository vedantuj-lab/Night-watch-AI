# NightWatch AI — Deployment & Operations Guide

## 1. Deployment Topology

NightWatch AI uses two containerized services connected to a shared PostgreSQL database (`DATABASE_URL`):

1. **Web Control Plane (`Dockerfile`)**
   - Builds the Vite SPA (`npm run build`) and serves both static assets and `/api/*` via `server.ts` on `PORT=3000`.
   - Health check endpoint: `GET /api/health` (verifies database connectivity with `SELECT 1` and returns worker telemetry if sharing a volume).
2. **Autonomous Worker (`Dockerfile.worker`)**
   - Runs `npx tsx worker/index.ts` continuously with `git`, `ca-certificates`, and headless Java (`default-jre-headless`) for repository workspaces and `@sonar/scan`.
   - Requires persistent or ephemeral scratch storage (`data/workspaces`, or custom `NIGHTWATCH_WORKSPACES_DIR`) and writable telemetry directory (`data/`).

## 2. Database & Migrations

Set `DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/nightwatch` in both web and worker containers. Migrations in `server/db/migrations/001_initial.ts` and `002_real_integrations.ts` run idempotently on server and worker startup.

## 3. Building & Running Containers

```bash
# Build web control plane image
docker build -t nightwatch-web -f Dockerfile .

# Build background worker image
docker build -t nightwatch-worker -f Dockerfile.worker .

# Run web container
docker run -d --name nightwatch-web -p 3000:3000 \
  -e NODE_ENV=production \
  -e APP_URL=https://nightwatch.example.com \
  -e DATABASE_URL="postgresql://..." \
  -e SESSION_SECRET="strong-random-32byte-secret" \
  nightwatch-web

# Run worker container
docker run -d --name nightwatch-worker \
  -e NODE_ENV=production \
  -e DATABASE_URL="postgresql://..." \
  -e SESSION_SECRET="same-strong-random-32byte-secret" \
  -e GITHUB_TOKEN="ghp_..." \
  -e TIRION_EXECUTABLE_PATH="/usr/local/bin/tirion" \
  -e SONARQUBE_URL="https://sonarcloud.io" \
  -e SONARQUBE_TOKEN="sqp_..." \
  nightwatch-worker
```

*Note*: Ensure `SESSION_SECRET` is identical across web and worker containers so user tokens encrypted by the web UI can be decrypted by the background worker.

## 4. Six-Hour Continuous Worker Execution & Monitoring

To verify a 6-hour continuous autonomous soak run in staging or production:

```bash
# Start a bounded 6-hour worker execution with 60-second poll intervals
WORKER_MAX_HOURS=6 WORKER_POLL_INTERVAL_MS=60000 npm run worker
```

During execution, the worker records:
- **`data/worker-health.json`**: Latest JSON snapshot (`status`, `uptimeSeconds`, `cycleCount`, `scansCompleted`, `workflowsCompleted`, `workflowsRecovered`, `apiFailures`, `agentFailures`, `retryCount`, `databaseHealthy`, `databaseLatencyMs`, `memoryRssMb`, `memoryHeapUsedMb`, `cpuUserMs`, `cpuSystemMs`, `tirionConfigured`).
- **`data/worker-metrics.log`**: Append-only JSONL cycle history (automatically rotated at 10 MB to `data/worker-metrics.prev.log`).
- **`GET /api/health`**: Surfaces the live web server database status alongside `workerHealth` when mounted on a shared data volume.

## 5. Production Checklist

- Serve behind HTTPS with a reverse proxy (`trust proxy` is enabled when `APP_URL` is configured).
- Configure real `SESSION_SECRET` (never rely on ephemeral fallback in production).
- Configure `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` with callback `<APP_URL>/auth/callback` if using popup OAuth.
- Mount `tirion` binary cleanly inside `Dockerfile.worker` or a custom base image and set `TIRION_EXECUTABLE_PATH`.
