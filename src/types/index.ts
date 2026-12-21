export interface User {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'DEVELOPER' | 'VIEWER';
  status: 'active' | 'deactivated';
  avatarUrl?: string | null;
  jobTitle?: string | null;
  themePreference?: string;
  timezone?: string;
  onboardingCompleted: boolean;
  onboardingSkipped: boolean;
  lastLoginAt?: string | null;
  createdAt: string;
}

export interface HealthComponentScore {
  key: string;
  label: string;
  weight: number;
  score: number | null;
  status: 'healthy' | 'warning' | 'critical' | 'unavailable';
  detail: string;
}

export interface HealthScoreReport {
  status: 'computed' | 'insufficient_data';
  overallScore: number | null;
  previousScore: number | null;
  delta: number | null;
  deltaReasons: string[];
  components: HealthComponentScore[];
}

export interface ScanCommandLog {
  ts: string;
  command: string;
  level: string;
  exitCode: number | null;
  durationMs: number;
  message: string;
}

export interface OutdatedDependencyItem {
  name: string;
  current: string;
  wanted: string;
  latest: string;
}

export interface NotificationItem {
  id: string;
  channel: string;
  severity: 'info' | 'warning' | 'critical' | string;
  title: string;
  message: string;
  readAt: string | null;
  createdAt: string;
}

export interface Repository {
  id: string;
  githubRepositoryId: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  language: string | null;
  status: string;
  scheduledScansEnabled: boolean;
  scanFrequency: 'hourly' | 'daily' | 'weekly' | 'manual';
  sonarqubeProjectKey: string | null;
  lastScanAt: string | null;
  healthScore: number | null;
  healthReport: HealthScoreReport;
  openVulnerabilities: number;
  dependencyStatus: string;
  securityStatus: string;
  buildStatus: string;
  sonarStatus: string;
  sonarAnalysisStatus?: string;
  packageManager?: string | null;
  commitSha?: string | null;
  outdatedPackages?: OutdatedDependencyItem[];
  executionLogs?: ScanCommandLog[];
  connectedAt: string;
}

export interface SecurityFinding {
  id: string;
  repositoryId: string;
  repositoryName: string;
  packageName: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  advisoryId: string | null;
  title: string;
  installedVersion: string;
  recommendedVersion: string | null;
  status: 'open' | 'triaged' | 'in_remediation' | 'resolved' | 'ignored';
  detectedAt: string;
}

export type TaskStatus =
  | 'Detected'
  | 'Investigating'
  | 'Waiting for approval'
  | 'In progress'
  | 'Verification'
  | 'Completed'
  | 'Failed'
  | 'Cancelled';

export interface RiskPolicyDecision {
  effectiveRiskLevel: 'low' | 'medium' | 'high';
  requiresHumanApproval: boolean;
  requiresEnhancedVerification: boolean;
  eligibleForAutonomousExecution: boolean;
  reasons: string[];
}

export interface MaintenanceTask {
  id: string;
  repositoryId: string;
  repositoryName: string;
  title: string;
  description: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  riskLevel: 'low' | 'medium' | 'high';
  status: TaskStatus;
  assignedAgent: string | null;
  proposedResolution: string | null;
  operationKey?: string | null;
  filesChanged?: string[];
  policyDecision?: RiskPolicyDecision | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSummary {
  name: string;
  role: string;
  configured: boolean;
  status: string;
  currentTask: string | null;
  lastActivity: string | null;
}

export interface AgentExecution {
  id: string;
  taskId: string;
  taskTitle: string;
  repositoryName: string;
  agentName: string;
  agentRole: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  logs: Array<{ ts: string; level: string; message: string }>;
  errorMessage: string | null;
}

export interface WorkflowStageHistoryEntry {
  step: string;
  status: string;
  checkpointRef: string;
  ts: string;
}

export interface WorkflowItem {
  id: string;
  repositoryId: string;
  repositoryName: string;
  taskId: string | null;
  operationKey?: string | null;
  currentStep: string;
  completedStages?: string[];
  stageHistory?: WorkflowStageHistoryEntry[];
  status: string;
  checkpointReference: string;
  retryCount: number;
  errorInfo?: string | null;
  resumedFromStage?: string | null;
  omegaRunId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RecoveryEventItem {
  id: string;
  workflowId: string;
  taskId: string | null;
  repositoryName: string;
  resumedStage: string;
  repeatedOperations: string[];
  reason: string;
  status: string;
  createdAt: string;
}

export interface PrePrCheckSummary {
  passed: boolean;
  reasons: string[];
  remoteBranchExists: boolean;
  testsPassed: boolean;
  buildPassed: boolean;
  sonarqubePassed: boolean;
  githubChecksStatus: string;
}

export interface PullRequestItem {
  id: string;
  taskId: string;
  repositoryId: string;
  repositoryName: string;
  githubPullRequestId: string | null;
  title: string;
  url: string;
  branchName: string;
  description: string;
  changesSummary: string;
  testsStatus: string;
  sonarqubeStatus: string;
  riskClassification: string;
  status: string;
  operationKey?: string | null;
  prePrChecks?: PrePrCheckSummary | null;
  createdAt: string;
}

export interface MorningReportData {
  reportDate: string;
  generatedAt: string;
  repositoriesScanned: number;
  issuesDetected: number;
  vulnerabilitiesDiscovered: number;
  dependenciesUpdated: number;
  repairsCompleted: number;
  testsPassed: number;
  testsFailed: number;
  sonarqubeResults: Array<{
    repository: string;
    status: string;
    message: string;
  }>;
  pullRequestsCreated: number;
  failedJobs: number;
  recoveredJobs: number;
  tasksRequiringAttention: Array<{
    id: string;
    repository: string;
    title: string;
    severity: string;
    status: string;
  }>;
}

export interface MorningReport {
  id: string;
  reportDate: string;
  reportData: MorningReportData;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  taskId: string | null;
  action: string;
  actor: string;
  details: unknown;
  timestamp: string;
}

export interface EnvironmentStatus {
  databaseMode: 'postgresql' | 'sqlite';
  github: { oauthConfigured: boolean; tokenConfigured: boolean; configured: boolean };
  tirion: { configured: boolean; executablePathSet: boolean };
  omega: { configured: boolean };
  sonarqube: { configured: boolean; url: string | null };
  gemini: { configured: boolean };
}

export interface OverviewResponse {
  hasRepositories: boolean;
  metrics: {
    repositoryHealthScore: number | null;
    connectedRepositories: number;
    activeAgents: number;
    totalMaintenanceTasks: number;
    openVulnerabilities: number;
    successfulRepairs: number;
    failedVerificationChecks: number;
    pendingPullRequests: number;
  };
  vulnerabilityBreakdown: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  repositories: Array<{
    id: string;
    fullName: string;
    healthScore: number | null;
    lastScanAt: string | null;
    defaultBranch: string;
  }>;
  latestExecution: {
    id: string;
    agentName: string;
    status: string;
    startedAt: string;
    completedAt: string | null;
    errorMessage: string | null;
    taskTitle: string;
    repositoryName: string;
  } | null;
  latestMorningReport: MorningReport | null;
  environmentStatus: EnvironmentStatus;
}
