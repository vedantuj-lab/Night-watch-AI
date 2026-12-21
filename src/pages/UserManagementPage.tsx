import {
  Activity,
  AlertTriangle,
  History,
  Plus,
  Search,
  Shield,
  Trash2,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ErrorBanner,
  LoadingSkeleton,
  PageHeader,
  formatDateTime,
} from '../components/ui/Primitives';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { AuditLogEntry, User } from '../types';

export function UserManagementPage() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'ADMIN' | 'DEVELOPER' | 'VIEWER'>('DEVELOPER');
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);
  const [activityTarget, setActivityTarget] = useState<User | null>(null);
  const [userActivity, setUserActivity] = useState<AuditLogEntry[]>([]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (searchTerm.trim()) params.set('search', searchTerm.trim());
      if (roleFilter !== 'all') params.set('role', roleFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);

      const res = await apiRequest<{ users: User[] }>(`/api/users?${params.toString()}`);
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load user directory');
    } finally {
      setLoading(false);
    }
  }, [searchTerm, roleFilter, statusFilter]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: newName,
          email: newEmail,
          password: newPassword,
          role: newRole,
        }),
      });
      setNotice(`User ${newEmail} created successfully with role ${newRole}.`);
      setNewName('');
      setNewEmail('');
      setNewPassword('');
      setAddModalOpen(false);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRoleChange = async (targetUserId: string, role: 'ADMIN' | 'DEVELOPER' | 'VIEWER') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/users/${targetUserId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      setNotice('User role updated successfully.');
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user role');
    }
  };

  const handleToggleStatus = async (targetUser: User) => {
    setError(null);
    setNotice(null);
    const endpoint = targetUser.status === 'active' ? 'deactivate' : 'reactivate';
    try {
      await apiRequest(`/api/users/${targetUser.id}/${endpoint}`, {
        method: 'POST',
      });
      setNotice(`User ${targetUser.email} has been ${endpoint}d.`);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${endpoint} user`);
    }
  };

  const handleDeleteUser = async () => {
    if (!deleteTarget) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/users/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      setNotice(`User ${deleteTarget.email} removed from system.`);
      setDeleteTarget(null);
      await loadUsers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user');
    } finally {
      setSubmitting(false);
    }
  };

  const handleViewActivity = async (targetUser: User) => {
    setActivityTarget(targetUser);
    setUserActivity([]);
    try {
      const res = await apiRequest<{ logs: AuditLogEntry[] }>(
        `/api/users/${targetUser.id}/activity`,
      );
      setUserActivity(res.logs);
    } catch {
      // ignore transient activity load error
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="User Management & RBAC Directory"
        description="Manage organization users, assign roles (ADMIN, DEVELOPER, VIEWER), deactivate accounts, and inspect individual audit records."
        actions={
          currentUser?.role === 'ADMIN' ? (
            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add New User
            </button>
          ) : undefined
        }
      />

      {error ? <ErrorBanner message={error} onRetry={() => void loadUsers()} /> : null}

      {notice ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 px-4 py-3 text-xs text-emerald-200">
          {notice}
        </div>
      ) : null}

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row gap-3 items-center justify-between rounded-lg border border-[#222833] bg-[#111419] p-4">
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search name or email..."
            className="w-full rounded-md border border-[#222833] bg-[#090B0E] pl-9 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        <div className="flex w-full sm:w-auto items-center gap-2">
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="rounded-md border border-[#222833] bg-[#090B0E] px-3 py-1.5 text-xs text-slate-300"
          >
            <option value="all">All Roles</option>
            <option value="ADMIN">Admin</option>
            <option value="DEVELOPER">Developer</option>
            <option value="VIEWER">Viewer</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-md border border-[#222833] bg-[#090B0E] px-3 py-1.5 text-xs text-slate-300"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active</option>
            <option value="deactivated">Deactivated</option>
          </select>
        </div>
      </div>

      {loading ? <LoadingSkeleton rows={5} /> : null}

      {!loading ? (
        <div className="rounded-lg border border-[#222833] bg-[#111419] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#222833] bg-[#0D1015] text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">User</th>
                  <th className="px-4 py-3 font-medium">Assigned Role</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Created / Last Login</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222833]">
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-slate-400">
                      No users found matching query.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => (
                    <tr key={u.id} className="hover:bg-[#161A21]/50 transition-colors">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-bold text-xs uppercase shrink-0">
                            {u.name ? u.name.slice(0, 2) : u.email.slice(0, 2)}
                          </div>
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-100 truncate">{u.name}</div>
                            <div className="text-[11px] text-slate-400 truncate">{u.email}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {currentUser?.role === 'ADMIN' ? (
                          <select
                            value={u.role}
                            onChange={(e) =>
                              void handleRoleChange(
                                u.id,
                                e.target.value as 'ADMIN' | 'DEVELOPER' | 'VIEWER',
                              )
                            }
                            className="rounded border border-[#222833] bg-[#090B0E] px-2 py-1 font-mono text-xs text-emerald-400"
                          >
                            <option value="ADMIN">ADMIN</option>
                            <option value="DEVELOPER">DEVELOPER</option>
                            <option value="VIEWER">VIEWER</option>
                          </select>
                        ) : (
                          <span className="font-mono text-xs font-semibold text-emerald-400">
                            {u.role}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            u.status === 'active'
                              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                              : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                          }`}
                        >
                          {u.status === 'active' ? (
                            <UserCheck className="h-3 w-3" />
                          ) : (
                            <UserX className="h-3 w-3" />
                          )}
                          {u.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[11px] text-slate-400 whitespace-nowrap">
                        <div>Created: {formatDateTime(u.createdAt)}</div>
                        {u.lastLoginAt ? (
                          <div className="text-slate-500">
                            Login: {formatDateTime(u.lastLoginAt)}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => void handleViewActivity(u)}
                          title="View user activity history"
                          className="inline-flex items-center gap-1 rounded border border-[#222833] bg-[#090B0E] px-2.5 py-1 text-[11px] text-slate-300 hover:bg-[#161A21]"
                        >
                          <History className="h-3.5 w-3.5" />
                          Logs
                        </button>

                        {currentUser?.role === 'ADMIN' && u.id !== currentUser.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleToggleStatus(u)}
                              className={`rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                u.status === 'active'
                                  ? 'border-amber-500/30 bg-amber-950/20 text-amber-300 hover:bg-amber-900/30'
                                  : 'border-emerald-500/30 bg-emerald-950/20 text-emerald-300 hover:bg-emerald-900/30'
                              }`}
                            >
                              {u.status === 'active' ? 'Deactivate' : 'Reactivate'}
                            </button>

                            <button
                              type="button"
                              onClick={() => setDeleteTarget(u)}
                              title="Delete user"
                              className="inline-flex items-center rounded border border-rose-500/30 bg-rose-950/20 p-1 text-rose-400 hover:bg-rose-900/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Add User Modal */}
      {addModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#090B0E]/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-lg border border-[#222833] bg-[#0D1015] p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#222833] pb-3">
              <h3 className="font-semibold text-slate-100 text-sm">Add New Organization User</h3>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300">Full Name</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Morgan Vance"
                  className="mt-1 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-slate-100"
                />
              </div>

              <div>
                <label className="block text-slate-300">Email Address</label>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="engineer@company.com"
                  className="mt-1 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-slate-100"
                />
              </div>

              <div>
                <label className="block text-slate-300">Initial Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="mt-1 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-slate-100"
                />
              </div>

              <div>
                <label className="block text-slate-300">Assigned Role</label>
                <select
                  value={newRole}
                  onChange={(e) =>
                    setNewRole(e.target.value as 'ADMIN' | 'DEVELOPER' | 'VIEWER')
                  }
                  className="mt-1 w-full rounded-md border border-[#222833] bg-[#090B0E] px-3 py-2 text-slate-100"
                >
                  <option value="ADMIN">ADMIN — Full system access & management</option>
                  <option value="DEVELOPER">DEVELOPER — Scans, tasks, & PR approvals</option>
                  <option value="VIEWER">VIEWER — Read-only dashboard access</option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="rounded-md border border-[#222833] bg-[#111419] px-4 py-2 font-medium text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-md bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
                >
                  {submitting ? 'Creating...' : 'Create User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Delete Confirmation Modal */}
      {deleteTarget ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#090B0E]/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-lg border border-rose-500/30 bg-[#0D1015] p-6 space-y-4">
            <div className="flex items-center gap-3 text-rose-400">
              <AlertTriangle className="h-6 w-6" />
              <h3 className="font-semibold text-slate-100 text-sm">Remove User Account</h3>
            </div>
            <p className="text-xs text-slate-300">
              Are you sure you want to permanently remove <span className="font-bold text-white">{deleteTarget.email}</span>?
            </p>
            <p className="text-[11px] text-amber-300 bg-amber-950/20 p-2.5 rounded border border-amber-500/30">
              System safety rule: You cannot remove the last active administrator.
            </p>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-md border border-[#222833] bg-[#111419] px-3.5 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleDeleteUser()}
                className="rounded-md bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
              >
                {submitting ? 'Removing...' : 'Confirm Remove'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* User Activity Log Drawer */}
      {activityTarget ? (
        <div className="fixed inset-y-0 right-0 z-50 w-full max-w-md border-l border-[#222833] bg-[#0D1015] shadow-2xl flex flex-col">
          <div className="flex items-center justify-between border-b border-[#222833] px-4 py-3.5">
            <div>
              <div className="text-sm font-semibold text-slate-100">User Audit Log</div>
              <div className="text-[11px] text-slate-400">{activityTarget.email}</div>
            </div>
            <button
              type="button"
              onClick={() => setActivityTarget(null)}
              className="rounded border border-[#222833] p-1 text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {userActivity.length === 0 ? (
              <p className="text-xs text-slate-400">No activity logs recorded for this user.</p>
            ) : (
              userActivity.map((log) => (
                <div key={log.id} className="rounded-md border border-[#222833] bg-[#111419] p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-emerald-400 font-semibold">{log.action}</span>
                    <span className="font-mono text-[10px] text-slate-500">
                      {formatDateTime(log.timestamp)}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-400 truncate">
                    {typeof log.details === 'string' ? log.details : JSON.stringify(log.details)}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
