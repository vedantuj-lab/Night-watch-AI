import { describe, expect, it } from 'vitest';
import { calculateRepositoryHealthScore } from '../server/services/healthScore.ts';

describe('Deterministic Repository Health Score', () => {
  it('returns insufficient_data when no completed scan exists', () => {
    const report = calculateRepositoryHealthScore({
      hasCompletedScan: false,
      totalDependencies: 0,
      outdatedDependencies: 0,
      openVulnerabilities: { critical: 0, high: 0, medium: 0, low: 0 },
      buildStatus: 'unknown',
      testsPassed: null,
      testsFailed: null,
      sonarqubeQualityGate: 'not_configured',
      unresolvedMaintenanceTasks: 0,
    });

    expect(report.status).toBe('insufficient_data');
    expect(report.overallScore).toBeNull();
  });

  it('computes a transparent deterministic score and explains deltas', () => {
    const baseline = calculateRepositoryHealthScore({
      hasCompletedScan: true,
      totalDependencies: 20,
      outdatedDependencies: 4,
      openVulnerabilities: { critical: 1, high: 0, medium: 1, low: 0 },
      buildStatus: 'passing',
      testsPassed: 18,
      testsFailed: 2,
      sonarqubeQualityGate: 'OK',
      unresolvedMaintenanceTasks: 2,
    });

    expect(baseline.status).toBe('computed');
    expect(baseline.overallScore).toBeTypeOf('number');
    expect(baseline.overallScore).toBeLessThan(100);

    const improved = calculateRepositoryHealthScore({
      hasCompletedScan: true,
      totalDependencies: 20,
      outdatedDependencies: 0,
      openVulnerabilities: { critical: 0, high: 0, medium: 0, low: 0 },
      buildStatus: 'passing',
      testsPassed: 20,
      testsFailed: 0,
      sonarqubeQualityGate: 'OK',
      unresolvedMaintenanceTasks: 0,
      previousScore: baseline.overallScore,
      previousComponents: Object.fromEntries(
        baseline.components.map((c) => [c.key, c.score]),
      ),
    });

    expect(improved.status).toBe('computed');
    expect(improved.overallScore).toBe(100);
    expect(improved.delta).toBeGreaterThan(0);
    expect(improved.deltaReasons.some((r) => r.includes('improved'))).toBe(true);
  });
});
