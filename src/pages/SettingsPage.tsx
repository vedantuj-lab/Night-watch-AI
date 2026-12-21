import { Save } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../context/AuthContext';
import {
  ErrorBanner,
  LoadingSkeleton,
  PageHeader,
  StatusText,
  formatDateTime,
} from '../components/ui/Primitives';
import { apiRequest } from '../lib/api';
import type { AuditLogEntry, EnvironmentStatus } from '../types';

interface SettingsResponse {
  settings: {
    hasUserGithubToken: boolean;
    sonarqubeUrl: string;
    hasUserSonarqubeToken: boolean;
    sonarqubeProjectKey: string;
    scanSchedule: 'hourly' | 'daily' | 'weekly' | 'manual';
    riskThreshold: 'low' | 'medium' | 'high';
    autoInvestigate: boolean;
    notifyCritical: boolean;
    notifyPrReady: boolean;
    notifyMorningReport: boolean;
    updatedAt: string | null;
  };
  environmentStatus: EnvironmentStatus;
}

export function SettingsPage() {
  const { user, refreshUser } = useAuth();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const [envStatus, setEnvStatus] = useState<EnvironmentStatus | null>(null);
  const [hasUserGithubToken, setHasUserGithubToken] = useState(false);
  const [hasUserSonarToken, setHasUserSonarToken] = useState(false);

  const [githubTokenInput, setGithubTokenInput] = useState('');
  const [sonarUrl, setSonarUrl] = useState('');
  const [sonarTokenInput, setSonarTokenInput] = useState('');
  const [sonarProjectKey, setSonarProjectKey] = useState('');
  const [scanSchedule, setScanSchedule] = useState<'hourly' | 'daily' | 'weekly' | 'manual'>('daily');
  const [riskThreshold, setRiskThreshold] = useState<'low' | 'medium' | 'high'>('medium');
  const [autoInvestigate, setAutoInvestigate] = useState(true);
  const [notifyCritical, setNotifyCritical] = useState(true);
  const [notifyPrReady, setNotifyPrReady] = useState(true);
  const [notifyMorningReport, setNotifyMorningReport] = useState(true);

  const [profileName, setProfileName] = useState(user?.name || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  const [sessions, setSessions] = useState<
    Array<{
      id: string;
      userAgent: string;
      ipAddress: string;
      createdAt: string;
      lastActiveAt: string;
      isCurrent: boolean;
    }>
  >([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, auditRes, sessionRes] = await Promise.all([
        apiRequest<SettingsResponse>('/api/users/settings'),
        apiRequest<{ logs: AuditLogEntry[] }>('/api/audit'),
        apiRequest<{
          sessions: Array<{
            id: string;
            userAgent: string;
            ipAddress: string;
            createdAt: string;
            lastActiveAt: string;
            isCurrent: boolean;
          }>;
        }>('/api/users/sessions'),
      ]);
      setEnvStatus(settingsRes.environmentStatus);
      setHasUserGithubToken(settingsRes.settings.hasUserGithubToken);
      setHasUserSonarToken(settingsRes.settings.hasUserSonarqubeToken);
      setSonarUrl(settingsRes.settings.sonarqubeUrl);
      setSonarProjectKey(settingsRes.settings.sonarqubeProjectKey);
      setScanSchedule(settingsRes.settings.scanSchedule);
      setRiskThreshold(settingsRes.settings.riskThreshold);
      setAutoInvestigate(settingsRes.settings.autoInvestigate);
      setNotifyCritical(settingsRes.settings.notifyCritical);
      setNotifyPrReady(settingsRes.settings.notifyPrReady);
      setNotifyMorningReport(settingsRes.settings.notifyMorningReport);
      setAuditLogs(auditRes.logs);
      setSessions(sessionRes.sessions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRevokeSession = async (sessionId: string) => {
    try {
      await apiRequest(`/api/users/sessions/${sessionId}`, { method: 'DELETE' });
      setSaveNotice('Session revoked successfully.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke session');
    }
  };

  const handleRevokeOtherSessions = async () => {
    try {
      await apiRequest('/api/users/sessions/revoke-others', { method: 'POST' });
      setSaveNotice('All other sessions revoked.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke other sessions');
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaveNotice(null);
    try {
      await apiRequest('/api/users/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ...(githubTokenInput.trim() ? { githubToken: githubTokenInput.trim() } : {}),
          sonarqubeUrl: sonarUrl.trim() || null,
          ...(sonarTokenInput.trim() ? { sonarqubeToken: sonarTokenInput.trim() } : {}),
          sonarqubeProjectKey: sonarProjectKey.trim() || null,
          scanSchedule,
          riskThreshold,
          autoInvestigate,
          notifyCritical,
          notifyPrReady,
          notifyMorningReport,
        }),
      });
      setGithubTokenInput('');
      setSonarTokenInput('');
      setSaveNotice('Integration and policy settings saved securely on the server.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    }
  };

  const handleProfileSave = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaveNotice(null);
    try {
      await apiRequest('/api/users/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name: profileName }),
      });
      await refreshUser();
      setSaveNotice('Profile updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update profile');
    }
  };

  const handlePasswordChange = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaveNotice(null);
    try {
      await apiRequest('/api/users/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setSaveNotice('Password updated successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change password');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings & Audit Trail"
        description="Configure repository integrations, SonarQube Cloud, agent thresholds, schedules, account security, and inspect audit records."
      />

      {loading ? <LoadingSkeleton rows={5} /> : null}
      {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

      {saveNotice ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 px-4 py-3 text-xs text-emerald-200">
          {saveNotice}
        </div>
      ) : null}

      {!loading ? (
        <div className="space-y-6">
          {/* Server Environment Readiness */}
          {envStatus ? (
            <div className="rounded-lg border border-[#222833] bg-[#111419] p-5">
              <h2 className="text-sm font-semibold text-slate-100">
                Server Environment Capabilities
              </h2>
              <div className="mt-4 grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
                <div className="flex items-center justify-between border-t border-[#222833] pt-2.5">
                  <span className="text-slate-400">GitHub OAuth / Token</span>
                  <StatusText
                    status={
                      envStatus.github.configured || hasUserGithubToken
                        ? 'Configured'
                        : 'not_configured'
                    }
                  />
                </div>
                <div className="flex items-center justify-between border-t border-[#222833] pt-2.5">
                  <span className="text-slate-400">Tirion Executable</span>
                  <StatusText status={envStatus.tirion.configured ? 'Configured' : 'not_configured'} />
                </div>
                <div className="flex items-center justify-between border-t border-[#222833] pt-2.5">
                  <span className="text-slate-400">Omega Runtime</span>
                  <StatusText
                    status={envStatus.omega.configured ? 'Configured' : 'Local checkpoints'}
                  />
                </div>
                <div className="flex items-center justify-between border-t border-[#222833] pt-2.5">
                  <span className="text-slate-400">SonarQube Cloud</span>
                  <StatusText
                    status={
                      envStatus.sonarqube.configured || hasUserSonarToken
                        ? 'Configured'
                        : 'not_configured'
                    }
                  />
                </div>
                <div className="flex items-center justify-between border-t border-[#222833] pt-2.5">
                  <span className="text-slate-400">Gemini Investigator</span>
                  <StatusText status={envStatus.gemini.configured ? 'Configured' : 'not_configured'} />
                </div>
                <div className="flex items-center justify-between border-t border-[#222833] pt-2.5">
                  <span className="text-slate-400">Database Engine</span>
                  <span className="font-mono text-slate-200">{envStatus.databaseMode}</span>
                </div>
              </div>
            </div>
          ) : null}

          {/* Integrations, Schedule, Risk & Notification Form */}
          <form
            onSubmit={handleSaveSettings}
            className="rounded-lg border border-[#222833] bg-[#111419] p-5 space-y-5"
          >
            <h2 className="text-sm font-semibold text-slate-100">
              Integration Credentials, Schedules & Guardrails
            </h2>
            <p className="text-xs text-slate-400">
              Tokens entered here are encrypted with AES-256-GCM on the server and never returned
              to the browser.
            </p>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="gh-token" className="block text-xs text-slate-300">
                  GitHub Personal Access Token{' '}
                  {hasUserGithubToken ? '(Saved on server)' : '(Optional)'}
                </label>
                <input
                  id="gh-token"
                  type="password"
                  value={githubTokenInput}
                  onChange={(e) => setGithubTokenInput(e.target.value)}
                  placeholder={hasUserGithubToken ? '•••••••••••• (leave blank to keep)' : 'ghp_...'}
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
                />
              </div>

              <div>
                <label htmlFor="sonar-url" className="block text-xs text-slate-300">
                  SonarQube Cloud URL
                </label>
                <input
                  id="sonar-url"
                  type="url"
                  value={sonarUrl}
                  onChange={(e) => setSonarUrl(e.target.value)}
                  placeholder="https://sonarcloud.io"
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
                />
              </div>

              <div>
                <label htmlFor="sonar-token" className="block text-xs text-slate-300">
                  SonarQube Access Token{' '}
                  {hasUserSonarToken ? '(Saved on server)' : '(Optional)'}
                </label>
                <input
                  id="sonar-token"
                  type="password"
                  value={sonarTokenInput}
                  onChange={(e) => setSonarTokenInput(e.target.value)}
                  placeholder={hasUserSonarToken ? '•••••••••••• (leave blank to keep)' : 'squ_...'}
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
                />
              </div>

              <div>
                <label htmlFor="sonar-key" className="block text-xs text-slate-300">
                  Default SonarQube Project Key
                </label>
                <input
                  id="sonar-key"
                  type="text"
                  value={sonarProjectKey}
                  onChange={(e) => setSonarProjectKey(e.target.value)}
                  placeholder="org_repository"
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
                />
              </div>

              <div>
                <label htmlFor="scan-sched" className="block text-xs text-slate-300">
                  Default Scan Schedule
                </label>
                <select
                  id="scan-sched"
                  value={scanSchedule}
                  onChange={(e) =>
                    setScanSchedule(e.target.value as 'hourly' | 'daily' | 'weekly' | 'manual')
                  }
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
                >
                  <option value="hourly">Hourly</option>
                  <option value="daily">Daily (Overnight)</option>
                  <option value="weekly">Weekly</option>
                  <option value="manual">Manual only</option>
                </select>
              </div>

              <div>
                <label htmlFor="risk-thresh" className="block text-xs text-slate-300">
                  Maximum Autonomous Investigation Risk Threshold
                </label>
                <select
                  id="risk-thresh"
                  value={riskThreshold}
                  onChange={(e) => setRiskThreshold(e.target.value as 'low' | 'medium' | 'high')}
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
                >
                  <option value="low">Low risk only</option>
                  <option value="medium">Up to Medium risk</option>
                  <option value="high">Up to High risk (human approval still required)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 border-t border-[#222833] pt-4 text-xs sm:grid-cols-2">
              <label className="flex items-center gap-2.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={autoInvestigate}
                  onChange={(e) => setAutoInvestigate(e.target.checked)}
                  className="h-4 w-4 rounded border-[#222833] bg-[#090B0E] accent-emerald-600"
                />
                Automatically investigate newly detected critical issues
              </label>
              <label className="flex items-center gap-2.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={notifyCritical}
                  onChange={(e) => setNotifyCritical(e.target.checked)}
                  className="h-4 w-4 rounded border-[#222833] bg-[#090B0E] accent-emerald-600"
                />
                Alert on critical vulnerability discovery
              </label>
              <label className="flex items-center gap-2.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={notifyPrReady}
                  onChange={(e) => setNotifyPrReady(e.target.checked)}
                  className="h-4 w-4 rounded border-[#222833] bg-[#090B0E] accent-emerald-600"
                />
                Notify when reviewable pull request is opened
              </label>
              <label className="flex items-center gap-2.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={notifyMorningReport}
                  onChange={(e) => setNotifyMorningReport(e.target.checked)}
                  className="h-4 w-4 rounded border-[#222833] bg-[#090B0E] accent-emerald-600"
                />
                Compile daily morning maintenance briefing
              </label>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save Configuration
              </button>
            </div>
          </form>

          {/* Profile & Security */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <form
              onSubmit={handleProfileSave}
              className="rounded-lg border border-[#222833] bg-[#111419] p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-slate-100">User Profile</h2>
              <div>
                <label htmlFor="prof-name" className="block text-xs text-slate-400">
                  Full Name
                </label>
                <input
                  id="prof-name"
                  type="text"
                  required
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
                />
              </div>
              <div>
                <div className="text-xs text-slate-400">Email Address</div>
                <div className="mt-1 font-mono text-xs text-slate-300">{user?.email}</div>
              </div>
              <button
                type="submit"
                className="rounded-md border border-[#222833] bg-[#090B0E] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#161A21]"
              >
                Update Profile
              </button>
            </form>

            <form
              onSubmit={handlePasswordChange}
              className="rounded-lg border border-[#222833] bg-[#111419] p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-slate-100">Security Settings</h2>
              <div>
                <label htmlFor="cur-pw" className="block text-xs text-slate-400">
                  Current Password
                </label>
                <input
                  id="cur-pw"
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="new-pw" className="block text-xs text-slate-400">
                  New Password
                </label>
                <input
                  id="new-pw"
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-sm text-slate-100"
                />
              </div>
              <button
                type="submit"
                className="rounded-md border border-[#222833] bg-[#090B0E] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#161A21]"
              >
                Change Password
              </button>
            </form>
          </div>

          {/* Active Sessions Management */}
          <div className="rounded-lg border border-[#222833] bg-[#111419]">
            <div className="flex items-center justify-between border-b border-[#222833] px-5 py-3.5">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">Active Sessions</h2>
                <p className="text-xs text-slate-400">
                  Manage active browser sessions and device logins.
                </p>
              </div>
              {sessions.filter((s) => !s.isCurrent).length > 0 ? (
                <button
                  type="button"
                  onClick={() => void handleRevokeOtherSessions()}
                  className="rounded border border-rose-500/30 bg-rose-950/20 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-900/30"
                >
                  Sign Out Other Sessions
                </button>
              ) : null}
            </div>
            <div className="divide-y divide-[#222833]">
              {sessions.length === 0 ? (
                <p className="p-5 text-xs text-slate-400">No active sessions found.</p>
              ) : (
                sessions.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-4 gap-2 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-200">{s.userAgent}</span>
                        {s.isCurrent ? (
                          <span className="rounded bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 font-mono text-[10px] text-emerald-400 font-bold">
                            Current Session
                          </span>
                        ) : null}
                      </div>
                      <div className="text-slate-400 text-[11px] font-mono mt-0.5">
                        IP: {s.ipAddress} • Created: {formatDateTime(s.createdAt)} • Last Active:{' '}
                        {formatDateTime(s.lastActiveAt)}
                      </div>
                    </div>
                    {!s.isCurrent ? (
                      <button
                        type="button"
                        onClick={() => void handleRevokeSession(s.id)}
                        className="rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1 text-[11px] text-slate-300 hover:bg-rose-950/30 hover:text-rose-300 transition-colors"
                      >
                        Revoke
                      </button>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Audit Trail */}
          <div className="rounded-lg border border-[#222833] bg-[#111419]">
            <div className="border-b border-[#222833] px-5 py-3.5 text-sm font-semibold text-slate-100">
              Immutable Audit Trail
            </div>
            {auditLogs.length === 0 ? (
              <p className="p-5 text-xs text-slate-400">No audit records recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#222833] bg-[#0D1015] text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Timestamp</th>
                      <th className="px-4 py-2.5 font-medium">Action</th>
                      <th className="px-4 py-2.5 font-medium">Actor</th>
                      <th className="px-4 py-2.5 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#222833]">
                    {auditLogs.slice(0, 25).map((log) => (
                      <tr key={log.id}>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                          {formatDateTime(log.timestamp)}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-emerald-400">{log.action}</td>
                        <td className="px-4 py-2.5 text-slate-300">{log.actor}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-500 max-w-md truncate">
                          {typeof log.details === 'string'
                            ? log.details
                            : JSON.stringify(log.details)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
