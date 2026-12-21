export type RiskLevel = 'low' | 'medium' | 'high';

export interface RiskPolicyEvaluation {
  effectiveRiskLevel: RiskLevel;
  requiresHumanApproval: boolean;
  requiresEnhancedVerification: boolean;
  eligibleForAutonomousExecution: boolean;
  reasons: string[];
}

const MAJOR_UPGRADE_PATTERN =
  /\b(major|migration|rewrite|schema)\b|(?<!without\s)\bbreaking\b|\bv\d+\s*->\s*v?\d+/i;
const SECURITY_CRITICAL_PATTERN =
  /\b(critical|cve-|ghsa-|rce|prototype pollution|sql injection|xss|auth|credential|token|secret)\b/i;

export function classifyMaintenanceRisk(params: {
  title: string;
  description: string;
  severity: string;
  declaredRiskLevel?: string | null;
  isMajorUpgrade?: boolean;
}): RiskLevel {
  const combined = `${params.title} ${params.description}`;
  const sev = params.severity.toLowerCase();

  if (
    sev === 'critical' ||
    params.declaredRiskLevel === 'high' ||
    params.isMajorUpgrade ||
    MAJOR_UPGRADE_PATTERN.test(combined) ||
    SECURITY_CRITICAL_PATTERN.test(combined)
  ) {
    return 'high';
  }

  if (sev === 'high' || sev === 'medium' || params.declaredRiskLevel === 'medium') {
    return 'medium';
  }

  return 'low';
}

export function evaluateRiskApprovalPolicy(params: {
  title: string;
  description: string;
  severity: string;
  declaredRiskLevel?: string | null;
  userRiskThreshold?: string | null;
  humanApproved?: boolean;
  isMajorUpgrade?: boolean;
}): RiskPolicyEvaluation {
  // Never blindly trust an AI model's low-risk suggestion if deterministic risk indicators are present
  const deterministicRisk = classifyMaintenanceRisk({
    title: params.title,
    description: params.description,
    severity: params.severity,
    declaredRiskLevel: params.declaredRiskLevel,
    isMajorUpgrade: params.isMajorUpgrade,
  });

  const threshold = (params.userRiskThreshold || 'medium').toLowerCase();
  const reasons: string[] = [];

  if (deterministicRisk === 'high') {
    reasons.push(
      'High-risk maintenance (security-critical or major/breaking change) always requires explicit human approval.',
    );
    return {
      effectiveRiskLevel: 'high',
      requiresHumanApproval: !params.humanApproved,
      requiresEnhancedVerification: true,
      eligibleForAutonomousExecution: Boolean(params.humanApproved),
      reasons,
    };
  }

  if (deterministicRisk === 'medium') {
    const needsApproval = threshold === 'low' || threshold === 'medium';
    reasons.push(
      needsApproval
        ? 'Medium-risk changes require enhanced verification and human policy approval.'
        : 'Medium-risk change cleared under user threshold policy with enhanced verification required.',
    );
    return {
      effectiveRiskLevel: 'medium',
      requiresHumanApproval: needsApproval && !params.humanApproved,
      requiresEnhancedVerification: true,
      eligibleForAutonomousExecution: !needsApproval || Boolean(params.humanApproved),
      reasons,
    };
  }

  reasons.push('Low-risk patch/maintenance eligible for autonomous execution when verification checks pass.');
  return {
    effectiveRiskLevel: 'low',
    requiresHumanApproval: false,
    requiresEnhancedVerification: false,
    eligibleForAutonomousExecution: true,
    reasons,
  };
}
