export interface ParsedDependency {
  name: string;
  declaredRange: string;
  cleanVersion: string;
  ecosystem: 'npm' | 'PyPI';
}

export interface OutdatedDependencyInfo {
  name: string;
  currentVersion: string;
  latestVersion: string;
  isOutdated: boolean;
}

export interface OsvVulnerabilityFinding {
  packageName: string;
  installedVersion: string;
  advisoryId: string;
  title: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  recommendedVersion: string | null;
}

function cleanSemver(raw: string): string {
  return raw.replace(/^[\^~>=<=\s]+/, '').split(' ')[0].trim();
}

export function parsePackageJsonDependencies(packageJsonRaw: string): ParsedDependency[] {
  try {
    const parsed = JSON.parse(packageJsonRaw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const merged = {
      ...(parsed.dependencies ?? {}),
      ...(parsed.devDependencies ?? {}),
    };
    return Object.entries(merged)
      .filter(([, ver]) => typeof ver === 'string' && !ver.startsWith('workspace:') && !ver.startsWith('file:'))
      .map(([name, declaredRange]) => ({
        name,
        declaredRange,
        cleanVersion: cleanSemver(declaredRange),
        ecosystem: 'npm' as const,
      }))
      .slice(0, 60);
  } catch {
    return [];
  }
}

export function parseRequirementsTxtDependencies(raw: string): ParsedDependency[] {
  const deps: ParsedDependency[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('-')) continue;
    const match = /^([A-Za-z0-9._-]+)\s*([=<>!~]+)\s*([A-Za-z0-9.*+-]+)/.exec(trimmed);
    if (match) {
      deps.push({
        name: match[1],
        declaredRange: `${match[2]}${match[3]}`,
        cleanVersion: match[3],
        ecosystem: 'PyPI',
      });
    }
  }
  return deps.slice(0, 60);
}

function mapCvssOrDatabaseSeverity(vuln: {
  severity?: Array<{ type: string; score: string }>;
  database_specific?: { severity?: string };
}): 'critical' | 'high' | 'medium' | 'low' {
  const dbSev = vuln.database_specific?.severity?.toUpperCase();
  if (dbSev === 'CRITICAL') return 'critical';
  if (dbSev === 'HIGH') return 'high';
  if (dbSev === 'MODERATE' || dbSev === 'MEDIUM') return 'medium';
  if (dbSev === 'LOW') return 'low';
  return 'medium';
}

export async function queryOsvVulnerabilities(
  deps: ParsedDependency[],
): Promise<{ findings: OsvVulnerabilityFinding[]; error?: string }> {
  const validDeps = deps.filter((d) => /^\d+\.\d+/.test(d.cleanVersion));
  if (validDeps.length === 0) return { findings: [] };

  try {
    const queries = validDeps.map((d) => ({
      version: d.cleanVersion,
      package: { name: d.name, ecosystem: d.ecosystem },
    }));

    const batchResp = await fetch('https://api.osv.dev/v1/querybatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queries }),
      signal: AbortSignal.timeout(12_000),
    });

    if (!batchResp.ok) {
      return { findings: [], error: `OSV API returned status ${batchResp.status}` };
    }

    const batchData = (await batchResp.json()) as {
      results?: Array<{ vulns?: Array<{ id: string }> }>;
    };

    const matchedIds: Array<{ dep: ParsedDependency; id: string }> = [];
    (batchData.results ?? []).forEach((res, idx) => {
      const dep = validDeps[idx];
      for (const v of (res.vulns ?? []).slice(0, 3)) {
        matchedIds.push({ dep, id: v.id });
      }
    });

    const limitedMatches = matchedIds.slice(0, 20);
    const detailed = await Promise.all(
      limitedMatches.map(async ({ dep, id }) => {
        try {
          const r = await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, {
            signal: AbortSignal.timeout(8_000),
          });
          if (!r.ok) {
            return {
              packageName: dep.name,
              installedVersion: dep.cleanVersion,
              advisoryId: id,
              title: `Security advisory ${id} affecting ${dep.name}`,
              severity: 'medium' as const,
              recommendedVersion: null,
            };
          }
          const vuln = (await r.json()) as {
            id: string;
            aliases?: string[];
            summary?: string;
            details?: string;
            severity?: Array<{ type: string; score: string }>;
            database_specific?: { severity?: string };
            affected?: Array<{
              ranges?: Array<{ events?: Array<{ fixed?: string }> }>;
            }>;
          };
          const cveAlias = vuln.aliases?.find((a) => a.startsWith('CVE-'));
          const fixedVersion =
            vuln.affected
              ?.flatMap((a) => a.ranges ?? [])
              .flatMap((rng) => rng.events ?? [])
              .find((ev) => ev.fixed)?.fixed ?? null;

          return {
            packageName: dep.name,
            installedVersion: dep.cleanVersion,
            advisoryId: cveAlias || vuln.id,
            title: vuln.summary || `Vulnerability in ${dep.name} (${cveAlias || vuln.id})`,
            severity: mapCvssOrDatabaseSeverity(vuln),
            recommendedVersion: fixedVersion,
          };
        } catch {
          return null;
        }
      }),
    );

    return {
      findings: detailed.filter((f): f is OsvVulnerabilityFinding => f !== null),
    };
  } catch (err) {
    return {
      findings: [],
      error: err instanceof Error ? err.message : 'OSV query failed',
    };
  }
}

export async function checkNpmOutdatedDependencies(
  deps: ParsedDependency[],
): Promise<OutdatedDependencyInfo[]> {
  const npmDeps = deps.filter((d) => d.ecosystem === 'npm').slice(0, 15);
  const results = await Promise.all(
    npmDeps.map(async (dep) => {
      try {
        const resp = await fetch(
          `https://registry.npmjs.org/${encodeURIComponent(dep.name)}/latest`,
          { signal: AbortSignal.timeout(6_000) },
        );
        if (!resp.ok) return null;
        const data = (await resp.json()) as { version?: string };
        const latest = data.version;
        if (!latest) return null;
        const isOutdated = Boolean(
          /^\d+\.\d+\.\d+/.test(dep.cleanVersion) && dep.cleanVersion !== latest,
        );
        return {
          name: dep.name,
          currentVersion: dep.cleanVersion,
          latestVersion: latest,
          isOutdated,
        };
      } catch {
        return null;
      }
    }),
  );
  return results.filter((r): r is OutdatedDependencyInfo => r !== null);
}
