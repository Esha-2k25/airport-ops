import { useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  CalendarClock,
  Check,
  FileText,
  Home,
  Menu,
  Monitor,
  Plane,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { AlertItem, Scenario, SectionId, SimulationSession } from '../types/api';
import { formatTimeOfDay } from '../utils/plainText';
import { formatDuration } from '../utils/timeFormat';
import { BrandMark } from './BrandMark';

interface ShellProps {
  activeSection: SectionId;
  onNavigate: (id: SectionId) => void;
  scenarios: Scenario[];
  activeScenario: Scenario | null;
  onSelectScenario: (id: string) => void;
  session: SimulationSession | null;
  alerts: AlertItem[];
  onAckAlert: (id: string) => Promise<void>;
  activeJobsCount: number;
  children: ReactNode;
}

const NAV_ITEMS: Array<{ id: SectionId; label: string; group?: string; Icon: typeof Home }> = [
  { id: 'home', label: 'Home', Icon: Home },
  { id: 'operations', label: 'Operations Centre', group: 'Live Floor', Icon: Monitor },
  { id: 'aircraft', label: 'Aircraft', Icon: Plane },
  { id: 'optimizer', label: 'Schedule Optimizer', group: 'Planning & Testing', Icon: CalendarClock },
  { id: 'simulator', label: 'Scenario Simulator', Icon: SlidersHorizontal },
  { id: 'risk', label: 'Delay Risk', Icon: AlertTriangle },
  { id: 'performance', label: 'Performance & Insights', group: 'Outcomes', Icon: BarChart3 },
  { id: 'reports', label: 'Reports', Icon: FileText },
];

export function Shell({
  activeSection,
  onNavigate,
  activeScenario,
  session,
  alerts,
  onAckAlert,
  activeJobsCount,
  children,
}: ShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const unreadAlerts = alerts.filter((a) => !a.acknowledged);
  const aircraftCount = activeScenario?.metadata_json?.summary?.turnarounds ?? 65;
  const standCount = activeScenario?.metadata_json?.summary?.stands ?? 65;

  const go = (id: SectionId) => {
    onNavigate(id);
    setMobileOpen(false);
    setNotifOpen(false);
  };

  return (
    <div className="ops-shell">
      <aside className={`ops-sidebar ${mobileOpen ? 'mobile-open' : ''}`} aria-label="Main navigation">
        <div>
          <div className="ops-brand-wrap" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <button type="button" className="ops-brand-btn" onClick={() => go('home')} aria-label="AirportOps Home">
              <BrandMark />
            </button>
            {mobileOpen && (
              <button
                type="button"
                className="icon-circle-btn"
                aria-label="Close navigation menu"
                onClick={() => setMobileOpen(false)}
              >
                <X size={16} />
              </button>
            )}
          </div>

          <nav className="ops-nav">
            {NAV_ITEMS.map(({ id, label, group, Icon }) => {
              const isActive = activeSection === id;
              return (
                <div key={id}>
                  {group && <div className="ops-nav-group-label">{group}</div>}
                  <button
                    type="button"
                    className={`ops-nav-item ${isActive ? 'active' : ''}`}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => go(id)}
                  >
                    <Icon size={17} strokeWidth={2} />
                    <span>{label}</span>
                  </button>
                </div>
              );
            })}
          </nav>
        </div>

        <div style={{ padding: '14px 16px', borderTop: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
            Active Shift Overview
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
            {aircraftCount} aircraft across {standCount} stands
          </div>
        </div>
      </aside>

      <div className="ops-right">
        <header className="ops-topbar">
          <div className="ops-topbar-left">
            <button
              type="button"
              className="ops-mobile-btn"
              aria-label="Open menu"
              aria-expanded={mobileOpen}
              onClick={() => setMobileOpen(true)}
            >
              <Menu size={18} />
            </button>
            {activeJobsCount > 0 && (
              <span className="badge badge-warn" role="status">
                Updating plan…
              </span>
            )}
          </div>

          <div className="ops-topbar-right">
            <button
              type="button"
              className="sim-pill"
              style={{ cursor: 'pointer' }}
              title="Open live operations view"
              onClick={() => go('operations')}
            >
              <span className={`sim-dot ${session?.clock_state === 'running' ? 'running' : ''}`} />
              <span>
                {session?.clock_state === 'running'
                  ? `Live Clock · T+${formatDuration(Math.round(session.sim_time_now))}`
                  : `${aircraftCount} Aircraft · ${standCount} Stands`}
              </span>
            </button>

            <div className="popover-anchor">
              <button
                type="button"
                className="icon-circle-btn"
                aria-label={`Notifications (${unreadAlerts.length} unread)`}
                aria-expanded={notifOpen}
                onClick={() => setNotifOpen((v) => !v)}
              >
                <Bell size={17} />
                {unreadAlerts.length > 0 && <span className="notif-badge">{unreadAlerts.length}</span>}
              </button>

              {notifOpen && (
                <div className="popover-panel" role="dialog" aria-label="Operational notifications">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ fontSize: '14px' }}>Notifications ({unreadAlerts.length})</strong>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setNotifOpen(false);
                        go('reports');
                      }}
                    >
                      Reports
                    </button>
                  </div>
                  {alerts.length === 0 ? (
                    <p style={{ margin: '6px 0', fontSize: '13px', color: 'var(--text-secondary)' }}>
                      No alerts recorded yet.
                    </p>
                  ) : (
                    alerts.slice(0, 8).map((a) => (
                      <div
                        key={a.id}
                        style={{
                          padding: '9px 10px',
                          borderRadius: '8px',
                          border: '1px solid var(--border-subtle)',
                          background: a.acknowledged ? 'var(--bg-canvas)' : 'var(--bg-raised)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '4px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
                          <span style={{ fontSize: '13px', fontWeight: 600 }}>{a.title}</span>
                          <span className="mono" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            {formatTimeOfDay(a.created_at)}
                          </span>
                        </div>
                        <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{a.message}</div>
                        {!a.acknowledged && (
                          <div>
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ height: '26px', fontSize: '12px', padding: '0 10px' }}
                              onClick={() => void onAckAlert(a.id)}
                            >
                              <Check size={13} />
                              Mark read
                            </button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="ops-main">{children}</main>
      </div>
    </div>
  );
}
