export interface HealthScoreInput {
  hasCompletedScan: boolean;
  totalDependencies: number;
  outdatedDependencies: number;
  openVulnerabilities: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  buildStatus: 'passing' | 'failing' | 'unknown';
  testsPassed: number | null;
  testsFailed: number | null;
  sonarqubeQualityGate: 'OK' | 'WARN' | 'ERROR' | 'not_configured';
  unresolvedMaintenanceTasks: number;
  previousScore?: number | null;
  previousComponents?: Record<string, number | null> | null;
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

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function classifyComponent(score: number | null): 'healthy' | 'warning' | 'critical' | 'unavailable' {
  if (score === null) return 'unavailable';
  if (score >= 80) return 'healthy';
  if (score >= 55) return 'warning';
  return 'critical';
}

export function calculateRepositoryHealthScore(input: HealthScoreInput): HealthScoreReport {
  if (!input.hasCompletedScan) {
    return {
      status: 'insufficient_data',
      overallScore: null,
      previousScore: input.previousScore ?? null,
      delta: null,
      deltaReasons: ['No completed repository scan is available yet. Run a scan to compute health metrics.'],
      components: [
        { key: 'dependencies', label: 'Dependency Health', weight: 20, score: null, status: 'unavailable', detail: 'Awaiting dependency scan' },
        { key: 'vulnerabilities', label: 'Vulnerability Severity', weight: 30, score: null, status: 'unavailable', detail: 'Awaiting security scan' },
        { key: 'build', label: 'Build Status', weight: 15, score: null, status: 'unavailable', detail: 'No CI/build telemetry collected' },
        { key: 'tests', label: 'Test Results', weight: 15, score: null, status: 'unavailable', detail: 'No test run recorded' },
        { key: 'sonarqube', label: 'SonarQube Quality Gate', weight: 10, score: null, status: 'unavailable', detail: 'Not evaluated' },
        { key: 'tasks', label: 'Unresolved Maintenance Tasks', weight: 10, score: null, status: 'unavailable', detail: 'Awaiting initial triage' },
      ],
    };
  }

  // 1. Dependency Health (20%)
  let depScore: number | null = null;
  let depDetail = 'No package manifest found';
  if (input.totalDependencies > 0) {
    const outdatedRatio = input.outdatedDependencies / input.totalDependencies;
    depScore = clampScore(100 - outdatedRatio * 100);
    depDetail = `${input.outdatedDependencies} outdated of ${input.totalDependencies} dependencies`;
  } else {
    depScore = 100;
    depDetail = '0 dependencies declared';
  }

  // 2. Vulnerability Severity (30%)
  const vulnPenalty =
    input.openVulnerabilities.critical * 28 +
    input.openVulnerabilities.high * 15 +
    input.openVulnerabilities.medium * 7 +
    input.openVulnerabilities.low * 2;
  const vulnScore = clampScore(100 - vulnPenalty);
  const totalVulns =
    input.openVulnerabilities.critical +
    input.openVulnerabilities.high +
    input.openVulnerabilities.medium +
    input.openVulnerabilities.low;
  const vulnDetail =
    totalVulns === 0
      ? '0 open vulnerabilities detected'
      : `${input.openVulnerabilities.critical} critical, ${input.openVulnerabilities.high} high, ${input.openVulnerabilities.medium} medium, ${input.openVulnerabilities.low} low`;

  // 3. Build Status (15%)
  let buildScore: number | null = null;
  let buildDetail = 'No CI workflow check status available';
  if (input.buildStatus === 'passing') {
    buildScore = 100;
    buildDetail = 'Latest default-branch checks passing';
  } else if (input.buildStatus === 'failing') {
    buildScore = 20;
    buildDetail = 'Latest default-branch check failed';
  }

  // 4. Test Results (15%)
  let testScore: number | null = null;
  let testDetail = 'No automated test suite results recorded';
  if (input.testsPassed !== null && input.testsFailed !== null) {
    const totalTests = input.testsPassed + input.testsFailed;
    if (totalTests > 0) {
      testScore = clampScore((input.testsPassed / totalTests) * 100);
      testDetail = `${input.testsPassed}/${totalTests} tests passing`;
    }
  }

  // 5. SonarQube Quality Status (10%)
  let sonarScore: number | null = null;
  let sonarDetail = 'SonarQube Cloud not configured';
  if (input.sonarqubeQualityGate === 'OK') {
    sonarScore = 100;
    sonarDetail = 'Quality gate passed (OK)';
  } else if (input.sonarqubeQualityGate === 'WARN') {
    sonarScore = 65;
    sonarDetail = 'Quality gate warning (WARN)';
  } else if (input.sonarqubeQualityGate === 'ERROR') {
    sonarScore = 25;
    sonarDetail = 'Quality gate failed (ERROR)';
  }

  // 6. Unresolved Maintenance Tasks (10%)
  const taskScore = clampScore(100 - input.unresolvedMaintenanceTasks * 12);
  const taskDetail = `${input.unresolvedMaintenanceTasks} unresolved maintenance task(s)`;

  const components: HealthComponentScore[] = [
    { key: 'dependencies', label: 'Dependency Health', weight: 20, score: depScore, status: classifyComponent(depScore), detail: depDetail },
    { key: 'vulnerabilities', label: 'Vulnerability Severity', weight: 30, score: vulnScore, status: classifyComponent(vulnScore), detail: vulnDetail },
    { key: 'build', label: 'Build Status', weight: 15, score: buildScore, status: classifyComponent(buildScore), detail: buildDetail },
    { key: 'tests', label: 'Test Results', weight: 15, score: testScore, status: classifyComponent(testScore), detail: testDetail },
    { key: 'sonarqube', label: 'SonarQube Quality Gate', weight: 10, score: sonarScore, status: classifyComponent(sonarScore), detail: sonarDetail },
    { key: 'tasks', label: 'Unresolved Maintenance Tasks', weight: 10, score: taskScore, status: classifyComponent(taskScore), detail: taskDetail },
  ];

  // Re-normalize weights across components that have real measured data
  const measured = components.filter((c) => c.score !== null);
  const measuredWeight = measured.reduce((acc, c) => acc + c.weight, 0);

  if (measured.length === 0 || measuredWeight < 50) {
    return {
      status: 'insufficient_data',
      overallScore: null,
      previousScore: input.previousScore ?? null,
      delta: null,
      deltaReasons: ['Insufficient measured signals to compute a reliable overall health score.'],
      components,
    };
  }

  const weightedSum = measured.reduce((acc, c) => acc + (c.score ?? 0) * c.weight, 0);
  const overallScore = clampScore(weightedSum / measuredWeight);

  const prev = input.previousScore ?? null;
  const delta = prev !== null ? overallScore - prev : null;

  const deltaReasons: string[] = [];
  if (prev === null) {
    deltaReasons.push(`Initial health score baseline computed from ${measured.length} measured components (${measuredWeight}% documented weight coverage).`);
  } else if (delta === 0) {
    deltaReasons.push('Overall health score is unchanged since the previous evaluation.');
  } else {
    const direction = (delta ?? 0) > 0 ? 'improved' : 'declined';
    deltaReasons.push(`Overall score ${direction} by ${Math.abs(delta ?? 0)} point(s) (from ${prev} to ${overallScore}).`);
  }

  if (input.previousComponents) {
    for (const comp of components) {
      const prevVal = input.previousComponents[comp.key];
      if (comp.score !== null && typeof prevVal === 'number' && comp.score !== prevVal) {
        const diff = comp.score - prevVal;
        deltaReasons.push(`${comp.label} ${diff > 0 ? '+' : ''}${diff} (${comp.detail}).`);
      }
    }
  }

  return {
    status: 'computed',
    overallScore,
    previousScore: prev,
    delta,
    deltaReasons,
    components,
  };
}
