import { useState, type ReactNode } from 'react';
import { Menu, X } from 'lucide-react';
import type { SectionId } from '../types/api';
import { BrandMark } from './BrandMark';

interface ShellProps {
  activeSection: SectionId;
  onSelectSection: (id: SectionId) => void;
  children: ReactNode;
}

const TOP_LINKS: Array<{ id: SectionId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'aircraft', label: 'Aircraft' },
  { id: 'planner', label: 'Planner' },
  { id: 'reports', label: 'Reports' },
];

export function Shell({ activeSection, onSelectSection, children }: ShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const navigate = (id: SectionId) => {
    onSelectSection(id);
    setMobileOpen(false);
  };

  return (
    <div className="way-shell">
      <header className="way-topbar">
        <div className="way-topbar-inner">
          <div className="way-brand-group">
            <button
              type="button"
              className="way-wordmark"
              onClick={() => navigate('overview')}
              aria-label="AirportOps home"
            >
              <BrandMark />
            </button>

            <nav className="way-nav" aria-label="Primary navigation">
              {TOP_LINKS.map((item) => {
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`way-nav-link ${isActive ? 'active' : ''}`}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => navigate(item.id)}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>

          <button
            type="button"
            className={`way-help-link way-help-desktop ${activeSection === 'how-it-works' ? 'active' : ''}`}
            aria-current={activeSection === 'how-it-works' ? 'page' : undefined}
            onClick={() => navigate('how-it-works')}
          >
            How this works
          </button>

          <button
            type="button"
            className="way-mobile-toggle"
            aria-expanded={mobileOpen}
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            onClick={() => setMobileOpen((v) => !v)}
          >
            {mobileOpen ? <X size={18} /> : <Menu size={18} />}
            <span>Menu</span>
          </button>
        </div>

        {mobileOpen && (
          <nav
            aria-label="Mobile navigation"
            style={{
              borderTop: '1px solid var(--border-divider)',
              padding: '10px 20px 16px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              background: 'var(--bg-surface)',
            }}
          >
            {TOP_LINKS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="link-action"
                style={{
                  padding: '8px 0',
                  color: activeSection === item.id ? 'var(--accent)' : 'var(--text-primary)',
                }}
                onClick={() => navigate(item.id)}
              >
                {item.label}
              </button>
            ))}
            <button
              type="button"
              className="link-action"
              style={{
                padding: '8px 0',
                color: activeSection === 'how-it-works' ? 'var(--accent)' : 'var(--text-secondary)',
              }}
              onClick={() => navigate('how-it-works')}
            >
              How this works
            </button>
          </nav>
        )}
      </header>

      <main className="way-main">{children}</main>
    </div>
  );
}
