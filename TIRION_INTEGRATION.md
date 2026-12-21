# NightWatch AI — Tirion Coding Agent Integration

NightWatch AI delegates approved repository code modifications to the **Tirion** coding agent CLI (`server/integrations/tirion.ts`) executed strictly as a constrained child process inside an isolated Git worktree.

---

## 1. CLI Discovery & Headless Execution Boundary

1. **Executable Resolution (`resolveTirionExecutable`)**:
   - Checks `TIRION_EXECUTABLE_PATH` (verifying `fs.constants.X_OK`), or resolves `tirion` on `PATH` (`which tirion`).
   - If no executable binary exists, `getTirionStatus().configured` returns `false` and `runTirionTask()` returns `{ status: 'unavailable', executed: false }` with concrete installation guidance—never simulating a fake code patch.

2. **Verified Non-Interactive CLI Flags (`runTirionTask`)**:
   ```text
   tirion --prompt "<boundedPrompt>" --prompt-permission-mode fail-on-ask --access workspace
   ```
   - `--prompt`: Provides task context, repository name, isolated branch constraint, and approved objective non-interactively.
   - `--prompt-permission-mode fail-on-ask`: Prevents interactive stdin prompts from hanging background worker jobs.
   - `--access workspace`: Constrains agent filesystem access cleanly to the worktree workspace.

---

## 2. Security & Sandbox Guarantees

- **Isolated Git Worktree Only**: `runTirionTask` refuses execution unless `worktreeDir` is provided and `git rev-parse --abbrev-ref HEAD` matches the maintenance branch (`nightwatch/fix-<taskId>`). `main`, `master`, and the default branch are strictly protected by `assertProtectedBranchUntouched`.
- **Canonical Workspace Confinement (`verifyWorktreeConfinement`)**: Before committing, NightWatch inspects `git status --porcelain`, verifies every modified/created file resolves canonically inside `worktreeDir`, and rejects `..` traversal or symlinks pointing outside the worktree.
- **No Shell Interpolation**: Executed via Node `execFile(..., { shell: false })` with timeout bounds (`180_000ms` default).
- **Least-Privilege Scrubbed Environment (`buildRestrictedTirionEnv`)**: Only `PATH`, `HOME`, `TERM`, `LC_ALL`, `PWD`, `NIGHTWATCH_SANDBOX_ROOT`, and explicit model keys (`TIRION_API_KEY`, `TIRION_MODEL`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) are forwarded. Sensitive NightWatch control-plane secrets (`GITHUB_TOKEN`, `SONARQUBE_TOKEN`, `SESSION_SECRET`, `DATABASE_URL`, `GITHUB_CLIENT_SECRET`, `OMEGA_CONFIGURATION`) are never present in the child process (`verified in tests/integrations.real.test.ts`).

---

## 3. Enabling Tirion in the Worker Image

Inside `Dockerfile.worker` (or your worker host):
```bash
npm install -g @tirioncode/tirion
export TIRION_EXECUTABLE_PATH="$(which tirion)"
```
When `tirion` is available on the worker host, the **Maintenance Engineer** stage executes real code edits on the isolated branch, hands off to `commitAndPushBranch`, runs automated verification (`npm test`, `npm run build`), checks SonarQube, and prepares a reviewable Pull Request.
