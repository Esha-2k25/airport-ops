import { useState, type ReactNode } from 'react';
import {
  Activity,
  Bell,
  CalendarClock,
  Clock,
  HelpCircle,
  Menu,
  Plane,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { Scenario, SectionId } from '../types/api';
import { BrandMark } from './BrandMark';

interface ShellProps {
  activeSection: SectionId;
  onSelectSection: (id: SectionId) => void;
  activeScenario: Scenario | null;
  activeJobsCount: number;
  unackedAlertsCount: number;
  children: ReactNode;
}

const NAV_ITEMS: Array<{
  id: SectionId;
  label: string;
  icon: typeof Activity;
}> = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'aircraft', label: 'Aircraft', icon: Plane },
  { id: 'plan', label: 'Plan', icon: CalendarClock },
  { id: 'whatif', label: 'What-if', icon: SlidersHorizontal },
  { id: 'risk', label: 'Delay risk', icon: Clock },
  { id: 'activity', label: 'Activity', icon: Bell },
];

export function Shell({
  activeSection,
  onSelectSection,
  activeScenario,
  activeJobsCount,
  unackedAlertsCount,
  children,
}: ShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const navigate = (id: SectionId) => {
    onSelectSection(id);
    setMobileOpen(false);
  };

  return (
    <div className="app-shell">
      {mobileOpen && (
        <div
          onClick={() => setMobileOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(19, 35, 52, 0.45)',
            zIndex: 35,
          }}
          aria-hidden="true"
        />
      )}

      <aside className={`app-rail ${mobileOpen ? 'open' : ''}`} aria-label="Main navigation">
        <div className="rail-brand-wrap">
          <BrandMark />
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <nav className="rail-nav" aria-label="Sections">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            let countText: string | null = null;
            if (item.id === 'activity') {
              if (activeJobsCount > 0) countText = `${activeJobsCount} running`;
              else if (unackedAlertsCount > 0) countText = String(unackedAlertsCount);
            }
            return (
              <button
                key={item.id}
                type="button"
                className={`rail-link ${isActive ? 'active' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => navigate(item.id)}
              >
                <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>{item.label}</span>
                {countText && <span className="rail-count">{countText}</span>}
              </button>
            );
          })}
        </nav>

        <div className="rail-footer">
          <button
            type="button"
            className={`rail-link ${activeSection === 'how-it-works' ? 'active' : ''}`}
            aria-current={activeSection === 'how-it-works' ? 'page' : undefined}
            onClick={() => navigate('how-it-works')}
          >
            <HelpCircle size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>How this works</span>
          </button>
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
            <Menu size={18} strokeWidth={1.75} />
          </button>
          <span style={{ fontWeight: 600, fontSize: '16px', whiteSpace: 'nowrap' }}>
            {activeScenario ? activeScenario.name : 'Loading schedule...'}
          </span>
          {activeScenario && (
            <span className="topbar-meta">
              {activeScenario.metadata_json.summary.turnarounds} aircraft ·{' '}
              {activeScenario.metadata_json.summary.stands} stands
            </span>
          )}
        </div>

        <div className="topbar-right">
          {activeJobsCount > 0 && (
            <span style={{ fontSize: '15px', color: 'var(--accent)', fontWeight: 500 }}>
              Updating plan...
            </span>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => navigate('activity')}
            aria-label="Open activity updates"
          >
            <Bell size={16} strokeWidth={1.75} />
            <span>
              {unackedAlertsCount > 0 ? `${unackedAlertsCount} updates` : 'Updates'}
            </span>
          </button>
        </div>
      </header>

      <main className="app-main">
        <div className="page-container">{children}</div>
      </main>
    </div>
  );
}
