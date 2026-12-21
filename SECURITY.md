# NightWatch AI — Security Policy & Architecture

## 1. Threat Model & Core Guarantees

NightWatch AI automates maintenance workflows across source code repositories, which requires strict isolation around credentials, shell commands, external URLs, and Git branches:
- **Zero Auto-Merge Policy**: NightWatch AI never automatically merges pull requests.
- **Protected Branch Enforcement**: Branches matching `main`, `master`, `production`, and `release/*` are strictly protected against direct commits or force pushes by maintenance agents.
- **Human-in-the-Loop Risk Policy**: High-risk changes (critical/high CVEs, authentication/crypto/migrations/breaking upgrades) always require explicit human approval before Tirion executes edits.

## 2. Authentication, Sessions & Secret Management

- **Password Storage**: User passwords are hashed with salted `crypto.scrypt` using per-user 16-byte random salts (`server/routes/auth.ts`). Plaintext passwords are never logged or stored.
- **Sessions & Rate Limiting**: Bearer tokens are hashed with HMAC-SHA256 before persistence in the `sessions` table. `/api/auth` endpoints enforce per-IP rate limiting (429 with `Retry-After`) in non-test environments, and password-reset tokens are only exposed cleanly in automated tests or local loopback development without SMTP.
- **Token Encryption at Rest**: User-supplied GitHub PATs and SonarQube tokens are encrypted at rest with AES-256-GCM (`server/utils/crypto.ts`) derived from `SESSION_SECRET`. Secrets are never returned in API JSON responses or serialized into frontend bundles.
- **OAuth Cookies**: Popup OAuth state cookies use `httpOnly: true`, `sameSite: 'none'`, `secure: true`, `partitioned: true`, and signed CSRF state checks stored server-side in `oauth_states`.

## 3. Input Validation, SSRF, Command & Path Protections

- **Database Queries**: All SQL queries across PostgreSQL and SQLite use parameterized `$1, $2, ...` bindings (`server/db/index.ts`).
- **Command Execution**: Every child process (`git`, `npm`, `tirion`, `@sonar/scan`) executes via `execFile`/`spawn` with `shell: false` and explicit argument arrays—never shell interpolation.
- **Tirion Secret Stripping**: When invoking Tirion inside an isolated git worktree (`server/integrations/tirion.ts`), sensitive environment variables (`GITHUB_TOKEN`, `SONARQUBE_TOKEN`, `SESSION_SECRET`, `DATABASE_URL`, `GEMINI_API_KEY`, `GITHUB_CLIENT_SECRET`, `OMEGA_CONFIGURATION`) are removed from the subprocess environment.
- **Workspace Confinement**: Git mirrors and worktrees are confined inside `NIGHTWATCH_WORKSPACES_DIR` via canonical path resolution (`resolveConfinedPath`), blocking `..` traversal. Repository slugs (`validateOwnerRepo`) reject `.` and `..` path segments.
- **SSRF Protection**: Custom SonarQube server URLs (`server/integrations/sonarqube.ts`) must use `http:`/`https:` and are blocked from targeting cloud metadata (`169.254.0.0/16`, `metadata.google.internal`), loopback (`127.0.0.0/8`, `localhost`, `::1`), `0.0.0.0`, internal suffixes (`.internal`, `.local`), IPv6 ULA/link-local (`fc00:`, `fd00:`, `fe80:`, `::ffff:`), or private RFC1918 ranges.
- **XSS & Link Safety**: React escapes rendered content by default with zero raw HTML sinks, external pull request links on the UI (`src/pages/PullRequestsPage.tsx`) verify safe `http:`/`https:` URL schemes before rendering anchors, and in-app notifications (`server/services/notificationService.ts`) respect per-user opt-out preferences.
- **HTTP Headers**: `X-Powered-By` is disabled and `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy` headers are returned on responses.

## 4. Dependency Audit Status

- Running `bun audit` against `bun.lock` reports **1 low-severity advisory** (`node-forge <= 1.4.3`, transitive dependency of `@sonar/scan`). No critical, high, or moderate vulnerabilities are present in the dependency lockfile.

## 5. Vulnerability Disclosure

To report a security issue, please contact the repository maintainers privately rather than opening a public issue with exploit details. Include reproduction steps, affected component paths, and potential impact so a patch can be verified prior to disclosure.
