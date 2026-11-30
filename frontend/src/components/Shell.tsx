import { useState, type ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Clock,
  GanttChart,
  Layers,
  Menu,
  X,
} from 'lucide-react';
import type { Scenario, SectionId } from '../types/api';
import { BrandMark } from './BrandMark';

interface ShellProps {
  activeSection: SectionId;
  onSelectSection: (id: SectionId) => void;
  scenarios: Scenario[];
  activeScenarioId: string;
  onSelectScenario: (id: string) => void;
  activeJobsCount: number;
  unackedAlertsCount: number;
  children: ReactNode;
}

const NAV_ITEMS: Array<{
  id: SectionId;
  label: string;
  group: 'operations' | 'analysis' | 'system';
  icon: typeof Activity;
}> = [
  { id: 'overview', label: 'Operations overview', group: 'operations', icon: Activity },
  { id: 'schedule', label: 'Schedule optimization', group: 'operations', icon: GanttChart },
  { id: 'resources', label: 'Resources & bottlenecks', group: 'operations', icon: Layers },
  { id: 'disruptions', label: 'Disruption & what-if', group: 'analysis', icon: AlertTriangle },
  { id: 'risk', label: 'Delay risk simulation', group: 'analysis', icon: Clock },
  { id: 'insights', label: 'Historical insights', group: 'analysis', icon: BarChart3 },
  { id: 'monitor', label: 'Jobs & notifications', group: 'system', icon: Bell },
];

export function Shell({
  activeSection,
  onSelectSection,
  scenarios,
  activeScenarioId,
  onSelectScenario,
  activeJobsCount,
  unackedAlertsCount,
  children,
}: ShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const activeScenario = scenarios.find((s) => s.id === activeScenarioId) ?? null;

  const renderGroup = (group: 'operations' | 'analysis' | 'system', title: string) => (
    <div>
      <div className="rail-section-label">{title}</div>
      <nav className="rail-nav" aria-label={title}>
        {NAV_ITEMS.filter((n) => n.group === group).map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          let badge: string | null = null;
          let badgeWarn = false;
          if (item.id === 'monitor') {
            if (activeJobsCount > 0) {
              badge = `${activeJobsCount} active`;
            } else if (unackedAlertsCount > 0) {
              badge = String(unackedAlertsCount);
              badgeWarn = true;
            }
          }
          return (
            <button
              key={item.id}
              type="button"
              className={`rail-link ${isActive ? 'active' : ''}`}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => {
                onSelectSection(item.id);
                setMobileOpen(false);
              }}
            >
              <Icon size={16} strokeWidth={1.5} className="rail-icon" aria-hidden="true" />
              <span>{item.label}</span>
              {badge && <span className={`rail-badge ${badgeWarn ? 'warn' : ''}`}>{badge}</span>}
            </button>
          );
        })}
      </nav>
    </div>
  );

  return (
    <div className="app-shell">
      {mobileOpen && (
        <div
          onClick={() => setMobileOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(10, 14, 19, 0.72)',
            zIndex: 35,
          }}
          aria-hidden="true"
        />
      )}

      <aside className={`app-rail ${mobileOpen ? 'open' : ''}`} aria-label="Primary navigation">
        <div className="rail-brand-wrap" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <BrandMark />
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          >
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>

        {renderGroup('operations', 'Operations')}
        {renderGroup('analysis', 'Uncertainty & recovery')}
        {renderGroup('system', 'Execution & reports')}

        <div className="rail-footer">
          <span>Decision-support prototype</span>
          <span className="mono" style={{ fontSize: '11px' }}>
            Relative benchmark time (min)
          </span>
        </div>
      </aside>

      <header className="app-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label="Open navigation"
            onClick={() => setMobileOpen(true)}
          >
            <Menu size={16} strokeWidth={1.5} />
          </button>

          <label htmlFor="scenario-select" className="field-label" style={{ whiteSpace: 'nowrap' }}>
            Scenario
          </label>
          <select
            id="scenario-select"
            className="select select-sm"
            value={activeScenarioId}
            onChange={(e) => onSelectScenario(e.target.value)}
            disabled={scenarios.length === 0}
            style={{ minWidth: '210px', maxWidth: '320px' }}
          >
            {scenarios.length === 0 ? (
              <option value="">No scenarios imported</option>
            ) : (
              scenarios.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} v{s.version} ({s.source_filename})
                </option>
              ))
            )}
          </select>

          {activeScenario && (
            <span className="mono topbar-meta">
              {activeScenario.metadata_json.summary.turnarounds} TA · {activeScenario.metadata_json.summary.tasks} ops ·{' '}
              {activeScenario.metadata_json.summary.stands} stands · profile={activeScenario.config_json.profile}
            </span>
          )}
        </div>

        <div className="topbar-right">
          {activeJobsCount > 0 && (
            <button
              type="button"
              className="status-tag accent"
              onClick={() => onSelectSection('monitor')}
              style={{ cursor: 'pointer' }}
            >
              {activeJobsCount} job{activeJobsCount > 1 ? 's' : ''} running
            </button>
          )}
          <button
            type="button"
            className={`status-tag ${unackedAlertsCount > 0 ? 'warn' : ''}`}
            onClick={() => onSelectSection('monitor')}
            style={{ cursor: 'pointer' }}
          >
            <Bell size={13} strokeWidth={1.5} aria-hidden="true" />
            <span>{unackedAlertsCount} unread alerts</span>
          </button>
        </div>
      </header>

      <main className="app-main">
        <div className="page-container">{children}</div>
      </main>
    </div>
  );
}
