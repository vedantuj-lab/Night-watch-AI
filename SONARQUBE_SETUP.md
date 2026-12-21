# NightWatch AI — SonarQube Cloud Setup & Quality Gate Integration

NightWatch AI integrates **SonarQube Cloud** (`server/integrations/sonarqube.ts`, `server/routes/sonarqube.ts`) as an independent code-quality and security verification gate prior to Pull Request creation.

---

## 1. How SonarQube Integration Works in NightWatch AI

1. **Programmatic Scanner (`runSonarQubeAnalysis`)**:
   - Uses `@sonar/scan` (`5.1.0`) targeting `sonar.projectKey`, `sonar.projectBaseDir` (the isolated maintenance worktree), optional `sonar.organization`, and `sonar.branch.name` (`nightwatch/fix-<taskId>`), excluding `node_modules/**`, `dist/**`, `.git/**`, and `.scannerwork/**`.
   - Reads `ceTaskId` from `.scannerwork/report-task.txt` and polls `GET /api/ce/task?id=<ceTaskId>` (`pollComputeEngineTask`) with lifecycle statuses:
     - `Analysis submitted` -> `Analysis running` -> `Analysis completed` -> `Quality gate passed` / `Quality gate failed` (or `Analysis unavailable`).
2. **Web API Quality Gate & Metrics Lookup (`fetchSonarQubeProjectStatus`)**:
   - Queries `/api/qualitygates/project_status`, `/api/measures/component` (`bugs`, `vulnerabilities`, `code_smells`, `coverage`, `duplicated_lines_density`), and `/api/issues/search?resolved=false`.
   - Persists every evaluation into `sonarqube_analyses` and emits `sonarqube.status` SSE events.
3. **Hard Pull Request Gate**:
   - Inside Omega stage `evaluate_sonarqube` (`server/services/omegaMaintenanceWorkflow.ts`) and `verifyPrePullRequestChecks`:
     - If Quality Gate status is `ERROR`, the workflow fails cleanly (`Quality gate failed`) and **never creates a GitHub Pull Request** (`tests/integrations.real.test.ts`).
     - When unconfigured (missing `SONARQUBE_URL` / `SONARQUBE_TOKEN` / `projectKey`), NightWatch records `not_configured` / `Analysis unavailable` honestly rather than faking a pass.
4. **URL Validation & SSRF Guard (`validateSonarQubeUrl`)**:
   - Allows `https:` / `http:` public hosts; blocks loopback, link-local cloud metadata (`169.254.0.0/16`, `metadata.google.internal`), `.local`/`.internal`, `0.0.0.0`, private RFC1918 networks, and IPv6 ULA/link-local ranges (except loopback when `ALLOW_LOCAL_SONARQUBE_TEST=1` in test mode).

---

## 2. Connecting Your SonarQube Cloud Account

1. Sign in to **SonarQube Cloud** (`https://sonarcloud.io`) and select your organization.
2. Import your repository (e.g., `owner/repo`) with **CI-based analysis** (or note the generated **Organization Key** and **Project Key**, typically `org_repo`).
3. Create a **User Token** (`My Account -> Security -> Generate Tokens`).
4. Configure credentials in NightWatch AI via **either**:
   - **Environment Variables** (server + worker):
     ```env
     SONARQUBE_URL="https://sonarcloud.io"
     SONARQUBE_TOKEN="<your-sonarcloud-token>"
     SONARQUBE_ORGANIZATION="<your-sonarcloud-org>"
     ```
   - **Settings Page UI** (stored encrypted per-user with AES-256-GCM):
     Open **Settings & Audit Trail**, set SonarQube Cloud URL (`https://sonarcloud.io`), SonarQube Access Token, and Default Project Key, then save.
5. **Per-Repository Configuration**:
   - Open **Repositories**, click **Configure Repo** on your repository card, set `SonarQube Project Key`, and click **Save Repo Settings**.
   - Click **Check SonarQube Gate** (`GET /api/sonarqube/evaluate/:repositoryId`) to evaluate immediately or view results in **Security & Quality Centre**.

---

## 3. Container Java Prerequisite

`@sonar/scan` requires a Java runtime (JRE 17+) to run the SonarScanner engine during full source uploads:
- **`Dockerfile.worker`** installs `default-jre-headless` cleanly for production worker containers.
- Preview sandboxes without a JRE installed still evaluate `/api/qualitygates/project_status`, measures, and open issues over HTTPS cleanly, or surface `Analysis unavailable` honestly if local scanner execution cannot launch.
