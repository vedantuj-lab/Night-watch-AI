import { ArrowRight, CheckCircle2, Lock, ShieldCheck } from 'lucide-react';
import { useState } from 'react';

const HERO_IMAGE = '/src/assets/images/nightwatch_architecture_hero_1797767812721.jpg';

export function LandingPage({
  onGetStarted,
  onSignIn,
}: {
  onGetStarted: () => void;
  onSignIn: () => void;
}) {
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  return (
    <div className="min-h-screen bg-[#090B0E] text-slate-100">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-[#222833] bg-[#090B0E]/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
          >
            NightWatch AI
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-400">
            <a href="#capabilities" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              Capabilities
            </a>
            <a href="#workflow" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#architecture" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              Architecture
            </a>
            <a href="#security" className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0">
              Security
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={onSignIn}
              className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0"
            >
              Open Console
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero Section */}
        <section className="border-b border-[#222833] py-16 lg:py-24">
          <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 items-stretch gap-12 lg:grid-cols-12">
              <div className="flex flex-col justify-center space-y-6 lg:col-span-6">
                <div className="text-xs font-medium tracking-wide text-emerald-400">
                  Autonomous Repository Maintenance Platform
                </div>
                <h1
                  className="font-display font-bold tracking-tight text-slate-100"
                  style={{
                    fontSize: 'clamp(2.25rem, 4vw, 3.75rem)',
                    lineHeight: 1.08,
                    textWrap: 'balance',
                  }}
                >
                  Your AI Engineering Team Never Sleeps.
                </h1>
                <p className="max-w-xl text-base leading-relaxed text-slate-400 sm:text-lg">
                  NightWatch AI continuously monitors, investigates and maintains your software
                  repositories while keeping every change transparent and under your control.
                </p>

                <div className="flex flex-wrap items-center gap-4 pt-2">
                  <button
                    type="button"
                    onClick={onGetStarted}
                    className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 transition-colors whitespace-nowrap"
                  >
                    Create Workspace
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={onSignIn}
                    className="inline-flex items-center rounded-md border border-[#222833] bg-[#111419] px-5 py-2.5 text-sm font-medium text-slate-200 hover:bg-[#161A21] transition-colors whitespace-nowrap"
                  >
                    Sign In
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[#222833] pt-5 text-xs text-slate-400">
                  <span>Zero auto-merge policy</span>
                  <span aria-hidden="true">·</span>
                  <span>Deterministic health scoring</span>
                  <span aria-hidden="true">·</span>
                  <span>Full execution audit trail</span>
                </div>
              </div>

              <div className="lg:col-span-6">
                <div className="relative h-full min-h-[280px] overflow-hidden rounded-lg border border-[#222833] bg-[#111419]">
                  {!heroImgFailed ? (
                    <img
                      src={HERO_IMAGE}
                      alt="NightWatch AI infrastructure hardware rack with brushed aluminum server blades and fiber-optic telemetry cables"
                      referrerPolicy="no-referrer"
                      onError={() => setHeroImgFailed(true)}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full min-h-[280px] flex-col justify-between bg-gradient-to-br from-[#111419] via-[#0D1015] to-[#090B0E] p-8">
                      <ShieldCheck className="h-10 w-10 text-emerald-400" aria-hidden="true" />
                      <div className="space-y-2">
                        <div className="font-display text-lg font-semibold text-slate-200">
                          Continuous Maintenance Control Plane
                        </div>
                        <p className="text-sm text-slate-400">
                          GitHub integration, OSV vulnerability scanning, Tirion remediation,
                          Omega durable workflows, and SonarQube Cloud verification.
                        </p>
                      </div>
                    </div>
                  )}
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090B0E]/80 via-transparent to-transparent" />
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Product Intro & Capabilities (Asymmetric Bento Grid) */}
        <section id="capabilities" className="border-b border-[#222833] py-20">
          <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl space-y-3">
              <div className="text-xs font-medium text-emerald-400">Product Introduction</div>
              <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-100 sm:text-3xl">
                Built to eliminate maintenance backlogs without compromising review gates
              </h2>
              <p className="text-sm leading-relaxed text-slate-400 sm:text-base">
                Engineering teams lose hours each week triaging dependency alerts, outdated packages,
                and failing quality gates. NightWatch AI automates detection, root-cause analysis,
                and PR preparation while preserving strict human approval before merge.
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-3">
              <div className="rounded-lg border border-[#222833] bg-[#111419] p-6 lg:col-span-2">
                <div className="text-xs font-medium text-slate-400">01. Vulnerability & Dependency Triage</div>
                <h3 className="mt-2 font-display text-xl font-semibold text-slate-100">
                  Real CVE discovery via GitHub Advisories and OSV.dev
                </h3>
                <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-400">
                  NightWatch inspects repository manifests on your default branch, cross-references
                  every declared dependency against OSV.dev and GitHub Dependabot alerts, and compares
                  installed versions against upstream registries. Critical and high findings open
                  prioritized maintenance tasks automatically.
                </p>
              </div>

              <div className="rounded-lg border border-[#222833] bg-[#111419] p-6">
                <div className="text-xs font-medium text-slate-400">02. Deterministic Health</div>
                <h3 className="mt-2 font-display text-xl font-semibold text-slate-100">
                  Transparent scoring formula
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">
                  Scores are computed deterministically from dependency freshness, vulnerability
                  severity, CI build status, test pass rates, SonarQube gates, and open tasks—never
                  invented by an LLM.
                </p>
              </div>

              <div className="rounded-lg border border-[#222833] bg-[#111419] p-6">
                <div className="text-xs font-medium text-slate-400">03. Human-Gated Fixes</div>
                <h3 className="mt-2 font-display text-xl font-semibold text-slate-100">
                  Tirion coding execution
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">
                  Approved tasks are delegated to the Tirion coding agent on isolated branches. Every
                  change runs automated verification before a GitHub Pull Request is opened.
                </p>
              </div>

              <div className="rounded-lg border border-[#222833] bg-[#111419] p-6 lg:col-span-2">
                <div className="text-xs font-medium text-slate-400">04. Durable Orchestration & Morning Reports</div>
                <h3 className="mt-2 font-display text-xl font-semibold text-slate-100">
                  Checkpointed workflows with daily engineering briefings
                </h3>
                <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-400">
                  Omega tracks every scan, investigation, and repair step with durable checkpoints and
                  recovery retries. Each morning, NightWatch compiles verifiable metrics on scanned
                  repositories, opened PRs, SonarQube status, and tasks awaiting human approval.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* How It Works */}
        <section id="workflow" className="border-b border-[#222833] py-20">
          <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl space-y-2">
              <div className="text-xs font-medium text-violet-400">How It Works</div>
              <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-100 sm:text-3xl">
                Four auditable stages from detection to pull request
              </h2>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-8 md:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  num: '01.',
                  title: 'Connect & Scan',
                  body: 'Authorize GitHub repositories, configure scan cadence, and inspect manifests and CI status.',
                },
                {
                  num: '02.',
                  title: 'Investigate & Classify',
                  body: 'Root-cause agents analyze advisories, classify risk, and draft a remediation plan for review.',
                },
                {
                  num: '03.',
                  title: 'Execute & Verify',
                  body: 'After human approval, Tirion applies changes on a feature branch and validates tests and SonarQube gates.',
                },
                {
                  num: '04.',
                  title: 'Review & Report',
                  body: 'NightWatch opens a reviewable Pull Request—never auto-merging—and logs results in your Morning Report.',
                },
              ].map((step) => (
                <div key={step.num} className="border-t border-[#222833] pt-5">
                  <div className="font-mono text-sm font-semibold text-emerald-400">{step.num}</div>
                  <h3 className="mt-2 font-display text-lg font-semibold text-slate-100">
                    {step.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-400">{step.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Architecture & Integrations */}
        <section id="architecture" className="border-b border-[#222833] py-20">
          <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
              <div className="space-y-4 lg:col-span-6">
                <div className="text-xs font-medium text-emerald-400">Architecture Overview</div>
                <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-100 sm:text-3xl">
                  Decoupled API server, persistent storage, and dedicated worker runtime
                </h2>
                <p className="text-sm leading-relaxed text-slate-400 sm:text-base">
                  NightWatch AI separates the interactive REST API and React console from the
                  continuously running background worker. Deploy the worker to Google Cloud Run or
                  any container scheduler while keeping PostgreSQL as the source of truth for tasks,
                  checkpoints, audit records, and morning reports.
                </p>
              </div>

              <div className="lg:col-span-6">
                <div className="rounded-lg border border-[#222833] bg-[#111419] divide-y divide-[#222833]">
                  {[
                    {
                      name: 'Google AI Studio',
                      role: 'Application runtime & server-side Gemini root-cause analysis',
                    },
                    {
                      name: 'GitHub REST API & OAuth',
                      role: 'Authorized repository inspection, check status, and PR creation',
                    },
                    {
                      name: 'Tirion Coding Agent',
                      role: 'Isolated branch remediation execution via configured worker runtime',
                    },
                    {
                      name: 'Omega Orchestrator',
                      role: 'Durable workflow checkpoints, failure recovery, and retry tracking',
                    },
                    {
                      name: 'SonarQube Cloud',
                      role: 'Independent static analysis and quality gate verification',
                    },
                  ].map((item) => (
                    <div key={item.name} className="flex flex-col gap-1 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                      <span className="font-medium text-slate-100">{item.name}</span>
                      <span className="text-xs text-slate-400">{item.role}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Security & Reliability */}
        <section id="security" className="border-b border-[#222833] py-20">
          <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-8 lg:p-10">
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
                <div className="space-y-3 lg:col-span-5">
                  <div className="inline-flex items-center gap-2 text-xs font-medium text-amber-400">
                    <Lock className="h-4 w-4" aria-hidden="true" />
                    <span>Security & Reliability Invariants</span>
                  </div>
                  <h2 className="font-display text-2xl font-semibold text-slate-100">
                    Every repository mutation stays under human control
                  </h2>
                  <p className="text-sm leading-relaxed text-slate-400">
                    NightWatch AI is architected for zero-trust operations. Credentials stay on the
                    server, passwords are hashed with salted scrypt, and main branches remain
                    protected from autonomous merges.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
                  {[
                    'Never automatically merges into main or default branches',
                    'Server-side encrypted secrets with zero frontend token exposure',
                    'Parameterized PostgreSQL & SQLite queries with audit logging',
                    'Explicit "Not configured" reporting—never fabricated status checks',
                  ].map((point) => (
                    <div key={point} className="flex items-start gap-2.5 border-t border-[#222833] pt-4 text-sm text-slate-300">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                      <span>{point}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-[#222833] pt-6">
                <div className="text-sm text-slate-300">
                  Ready to connect your first repository and run a baseline scan?
                </div>
                <button
                  type="button"
                  onClick={onGetStarted}
                  className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 transition-colors whitespace-nowrap"
                >
                  Get Started
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="py-10">
        <div className="mx-auto flex max-w-[1280px] flex-col items-start justify-between gap-4 px-4 text-xs text-slate-500 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <span className="font-display font-semibold text-slate-300">NightWatch AI</span>
          <div className="flex flex-wrap items-center gap-5">
            <a href="#capabilities" className="hover:text-slate-300">Capabilities</a>
            <a href="#workflow" className="hover:text-slate-300">Workflow</a>
            <a href="#architecture" className="hover:text-slate-300">Architecture</a>
            <a href="#security" className="hover:text-slate-300">Security</a>
          </div>
          <span>Autonomous Software Maintenance & Reliability</span>
        </div>
      </footer>
    </div>
  );
}
