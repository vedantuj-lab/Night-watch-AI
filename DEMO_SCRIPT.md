# NightWatch AI — 3-Minute Video Demonstration Script

**Event:** WeMakeDevs Night Shift 2026 Hackathon  
**Target Duration:** Exactly 3:00 Minutes (180 Seconds)  
**Title:** *NightWatch AI: Your AI Engineering Team Never Sleeps*  

---

## Video Scene & Narration Breakdown

### Scene 1: Introduction & Executive Control Plane (0:00 – 0:30)

- **Visual:** Display the NightWatch AI Web Console homepage and Overview Dashboard (`http://localhost:3000`). Highlight the **Health Score (78/100)**, **Security Centre**, and active user role badge (`ADMIN`).
- **Narration:**  
  > *"Welcome to NightWatch AI — Your AI Engineering Team That Never Sleeps. Software maintenance is relentless. Security advisories, breaking dependency updates, and code quality regressions hit engineering teams overnight. NightWatch AI is an autonomous, 5-agent engineering team that continuously monitors repositories, triages vulnerabilities, executes sandboxed code repairs, and prepares reviewable pull requests for human approval — without ever merging automatically into protected branches."*

---

### Scene 2: Autonomous Triage & Repository Scanning (0:30 – 1:00)

- **Visual:** Click **Repositories** → Click **Run Initial Scan** on `acme/fixture-service`. Show real execution logs streaming in real-time (`npm audit`, `npm outdated`, Dependabot, OSV advisories).
- **Narration:**  
  > *"Watch as our Repository Analyst agent runs real npm security scans and package inspection against our repository fixture. It detects a critical vulnerability in an outdated dependency, evaluates a 3-tier risk classification policy, and creates a maintenance task in the triage queue."*

---

### Scene 3: Tirion Code Repair & Omega Orchestration (1:00 – 1:30)

- **Visual:** Switch to **Agent Activity** & **Maintenance Tasks**. Show task `Patch index export safely` entering execution. Show Tirion running inside an isolated Git worktree (`--prompt --prompt-permission-mode fail-on-ask --access workspace`).
- **Narration:**  
  > *"Next, the Maintenance Engineer delegates code repair to Tirion. Tirion executes headlessly inside a strictly confined Git worktree — completely stripped of session tokens, passwords, or cloud credentials. Notice how Omega stateful orchestration checkpoints every single stage of the 11-step maintenance pipeline into an immutable SQLite ledger."*

---

### Scene 4: Pull-The-Plug SIGKILL Crash Recovery (1:30 – 2:10)

- **Visual:** Open a terminal window alongside the dashboard. Identify the running background worker PID (`worker/index.ts`). Issue a real OS-level `kill -9 <worker-pid>`. Show process termination. Then launch Worker #2 (`npm run worker`). Watch as Worker #2 discovers the interrupted `Running` workflow in SQLite, resumes from the exact stage (`run_verification`), and completes without re-executing Tirion or creating duplicate PRs.
- **Narration:**  
  > *"Now for the ultimate resilience test: the pull-the-plug SIGKILL crash recovery demonstration. We issue a hard `kill -9` to our running worker daemon right in the middle of workflow execution. The worker process dies instantly. Now we launch a fresh worker process. Thanks to Omega's persistent checkpointing and idempotency ledger, Worker #2 discovers the interrupted workflow, resumes seamlessly from the exact checkpoint, and verifies the repair — with zero duplicate PRs and zero repeated Tirion calls."*

---

### Scene 5: SonarQube Quality Gate & Reviewable Pull Request (2:10 – 2:40)

- **Visual:** Navigate to **Pull Requests**. Display the newly opened GitHub PR with pre-PR check badges (`build: PASSED`, `tests: PASSED`, `sonarqube: PASSED`, `risk: LOW`).
- **Narration:**  
  > *"Before any PR is created, our Quality Inspector agent executes test suites and polls SonarQube Cloud. If the Quality Gate returns ERROR, PR creation is strictly blocked. Once all checks pass, a clean, reviewable Pull Request is created on GitHub for human sign-off."*

---

### Scene 6: Morning Briefing, User Directory & Conclusion (2:40 – 3:00)

- **Visual:** Navigate to **Morning Reports** and export the JSON/Markdown briefing. Briefly show the **User Directory** with role badges (`ADMIN`, `DEVELOPER`, `VIEWER`).
- **Narration:**  
  > *"When engineering teams wake up, they receive a comprehensive Morning Report detailing all overnight scans, repairs, SonarQube quality gates, and pending approvals. With 3-tier RBAC, session revocation, and 100% verified test coverage, NightWatch AI ensures your software stays secure, healthy, and reliable around the clock. Thank you!"*

---

## Production Recording Checklist

- [ ] Screen resolution set to 1920x1080 (1080p).
- [ ] Clear audio narration / voiceover with noise cancellation.
- [ ] Video duration verified to be under **3 minutes (180 seconds)**.
- [ ] Uploaded to YouTube (Unlisted/Public) or Google Drive (Public link).
