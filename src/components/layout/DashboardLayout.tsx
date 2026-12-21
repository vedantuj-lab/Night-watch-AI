import {
  Activity,
  Bell,
  Bot,
  CheckCheck,
  FileBarChart2,
  FolderGit2,
  GitPullRequest,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Settings,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '../../context/AuthContext';
import { apiRequest } from '../../lib/api';
import { subscribeToNightWatchEvents } from '../../lib/sse';
import type { NotificationItem } from '../../types';
import { formatDateTime } from '../ui/Primitives';

export type DashboardRoute =
  | 'overview'
  | 'repositories'
  | 'security'
  | 'tasks'
  | 'agents'
  | 'pull-requests'
  | 'reports'
  | 'users'
  | 'settings';

const NAV_ITEMS: Array<{ id: DashboardRoute; label: string; icon: typeof LayoutDashboard; adminOnly?: boolean }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'repositories', label: 'Repositories', icon: FolderGit2 },
  { id: 'security', label: 'Security Centre', icon: ShieldAlert },
  { id: 'tasks', label: 'Maintenance Tasks', icon: ListChecks },
  { id: 'agents', label: 'Agent Activity', icon: Bot },
  { id: 'pull-requests', label: 'Pull Requests', icon: GitPullRequest },
  { id: 'reports', label: 'Morning Reports', icon: FileBarChart2 },
  { id: 'users', label: 'User Directory', icon: Users, adminOnly: true },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function DashboardLayout({
  activeRoute,
  onNavigate,
  children,
}: {
  activeRoute: DashboardRoute;
  onNavigate: (route: DashboardRoute) => void;
  children: ReactNode;
}) {
  const { user, logout } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await apiRequest<{
        notifications: NotificationItem[];
        unreadCount?: number;
      }>('/api/notifications');
      setNotifications(res.notifications);
      setUnreadCount(
        typeof res.unreadCount === 'number'
          ? res.unreadCount
          : res.notifications.filter((n) => !n.readAt).length,
      );
    } catch {
      // ignore transient polling failure
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    const unsub = subscribeToNightWatchEvents((evt) => {
      if (evt.event === 'notification.created' || evt.event === 'scan.progress' || evt.event === 'pr.created') {
        void loadNotifications();
      }
    });
    return unsub;
  }, [loadNotifications]);

  const handleMarkRead = async (id: string) => {
    try {
      await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
      await loadNotifications();
    } catch {
      // ignore
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
      await loadNotifications();
    } catch {
      // ignore
    }
  };

  const handleSelect = (route: DashboardRoute) => {
    onNavigate(route);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen bg-[#090B0E] text-slate-100 lg:flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-[#222833] lg:bg-[#0D1015]">
        <div className="flex h-16 items-center justify-between border-b border-[#222833] px-5">
          <div className="flex items-center gap-2.5">
            <Activity className="h-5 w-5 text-emerald-400 shrink-0" aria-hidden="true" />
            <span className="font-display text-base font-bold tracking-tight text-slate-100 whitespace-nowrap">
              NightWatch AI
            </span>
          </div>
          <button
            type="button"
            onClick={() => setNotificationsOpen((prev) => !prev)}
            aria-label="Toggle notifications"
            className="relative rounded-md border border-[#222833] bg-[#111419] p-1.5 text-slate-300 hover:bg-[#161A21] hover:text-white"
          >
            <Bell className="h-4 w-4" aria-hidden="true" />
            {unreadCount > 0 ? (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold text-slate-950">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            ) : null}
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="Dashboard navigation">
          {NAV_ITEMS.filter((item) => !item.adminOnly || user?.role === 'ADMIN').map((item) => {
            const Icon = item.icon;
            const active = activeRoute === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                className={`flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#161A21] text-emerald-400'
                    : 'text-slate-400 hover:bg-[#13171D] hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[#222833] p-4">
          <div className="flex items-center justify-between">
            <div className="truncate text-sm font-medium text-slate-200">{user?.name}</div>
            <span className="rounded bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-mono font-bold text-emerald-400">
              {user?.role || 'DEVELOPER'}
            </span>
          </div>
          <div className="truncate text-xs text-slate-500">{user?.email}</div>
          <button
            type="button"
            onClick={() => void logout()}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-md border border-[#222833] bg-[#111419] px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#161A21] hover:text-white transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Top Header */}
      <div className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-[#222833] bg-[#0D1015]/95 px-4 backdrop-blur lg:hidden">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <span className="font-display text-sm font-bold text-slate-100 whitespace-nowrap">
            NightWatch AI
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setNotificationsOpen((prev) => !prev)}
            aria-label="Toggle notifications"
            className="relative inline-flex h-10 w-10 items-center justify-center rounded-md border border-[#222833] text-slate-300 hover:bg-[#161A21]"
          >
            <Bell className="h-4 w-4" aria-hidden="true" />
            {unreadCount > 0 ? (
              <span className="absolute right-1.5 top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-emerald-500 px-1 text-[10px] font-bold text-slate-950">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label="Toggle navigation menu"
            className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-[#222833] text-slate-300 hover:bg-[#161A21]"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Notifications Panel Drawer */}
      {notificationsOpen ? (
        <div className="fixed inset-y-0 right-0 z-40 w-full max-w-sm border-l border-[#222833] bg-[#0D1015] shadow-2xl flex flex-col">
          <div className="flex items-center justify-between border-b border-[#222833] px-4 py-3.5">
            <div>
              <div className="text-sm font-semibold text-slate-100">Notifications</div>
              <div className="text-[11px] text-slate-400">
                {unreadCount} unread alert{unreadCount === 1 ? '' : 's'}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {unreadCount > 0 ? (
                <button
                  type="button"
                  onClick={() => void handleMarkAllRead()}
                  className="inline-flex items-center gap-1 rounded border border-[#222833] bg-[#111419] px-2.5 py-1 text-[11px] text-emerald-400 hover:bg-[#161A21]"
                >
                  <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Mark all read
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setNotificationsOpen(false)}
                aria-label="Close notifications"
                className="rounded border border-[#222833] p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[#222833]">
            {notifications.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">
                No notifications yet. Critical vulnerability alerts, reviewable PR openings, and
                morning briefings appear here based on your Settings preferences.
              </div>
            ) : (
              notifications.map((n) => (
                <div
                  key={n.id}
                  className={`p-4 space-y-1.5 ${n.readAt ? 'opacity-65' : 'bg-[#111419]'}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span
                      className={`text-[11px] font-mono uppercase ${
                        n.severity === 'critical'
                          ? 'text-rose-400'
                          : n.severity === 'warning'
                            ? 'text-amber-400'
                            : 'text-emerald-400'
                      }`}
                    >
                      {n.severity}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatDateTime(n.createdAt)}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-slate-100">{n.title}</div>
                  <p className="text-xs text-slate-400">{n.message}</p>
                  {!n.readAt ? (
                    <button
                      type="button"
                      onClick={() => void handleMarkRead(n.id)}
                      className="mt-1 text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
                    >
                      Mark read
                    </button>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {/* Mobile Drawer */}
      {mobileMenuOpen ? (
        <div className="fixed inset-0 top-14 z-20 bg-[#090B0E]/95 p-4 lg:hidden overflow-y-auto">
          <nav className="space-y-1" aria-label="Mobile dashboard navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeRoute === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelect(item.id)}
                  className={`flex w-full items-center gap-3 rounded-md px-3 py-3 text-sm font-medium ${
                    active
                      ? 'bg-[#161A21] text-emerald-400'
                      : 'text-slate-300 hover:bg-[#13171D]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
          <div className="mt-6 border-t border-[#222833] pt-4">
            <div className="text-sm font-medium text-slate-200">{user?.name}</div>
            <div className="text-xs text-slate-500">{user?.email}</div>
            <button
              type="button"
              onClick={() => void logout()}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-md border border-[#222833] bg-[#111419] px-3 py-2.5 text-sm font-medium text-slate-300"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              Sign Out
            </button>
          </div>
        </div>
      ) : null}

      {/* Main Content */}
      <main className="min-w-0 flex-1">
        <div className="mx-auto max-w-[1280px] px-4 py-6 sm:px-6 lg:px-8">{children}</div>
      </main>
    </div>
  );
}
