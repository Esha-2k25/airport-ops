import { ArrowRight, CloudRain, Layers, MapPin, Plane, SlidersHorizontal, Truck, Users } from 'lucide-react';
import type { Scenario, SectionId, SimulatorTabId } from '../types/api';
import {
  CardOperationsArt,
  CardOptimizerArt,
  CardSimulatorArt,
} from '../components/ApronIllustrations';

interface HomePageProps {
  activeScenario: Scenario | null;
  onNavigate: (id: SectionId) => void;
  onOpenPreset: (tab: SimulatorTabId, presetId: string) => void;
}

export function HomePage({ activeScenario, onNavigate, onOpenPreset }: HomePageProps) {
  const summary = activeScenario?.metadata_json?.summary;
  const turnarounds = summary?.turnarounds ?? 65;
  const stands = summary?.stands ?? 65;
  const tasks = summary?.tasks ?? 592;
  const providers = summary?.providers ?? 5;

  return (
    <>
      {/* Crisp Daylight Hero */}
      <section className="home-hero" aria-label="AirportOps welcome">
        <div className="home-hero-copy">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span className="badge badge-ok" style={{ border: '1px solid #047857' }}>
              Live Airport Turnaround Control
            </span>
          </div>
          <h1 className="home-hero-title">
            <span>
              Every aircraft.
              <br />
              Every minute counts.
            </span>
          </h1>
          <p style={{ margin: 0, fontSize: '15px', color: 'var(--text-secondary)', maxWidth: '46ch' }}>
            Coordinate ground crews from arrival to push-back, eliminate avoidable gate delays, and test weather or
            equipment disruptions before they hit the apron.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '6px' }}>
            <button type="button" className="btn btn-primary" onClick={() => onNavigate('operations')}>
              Open Operations Centre <ArrowRight size={16} />
            </button>
            <button type="button" className="btn" onClick={() => onNavigate('optimizer')}>
              Schedule Optimizer <ArrowRight size={16} />
            </button>
          </div>
        </div>

        <div className="home-hero-art">
          <img
            src="/hero-aircraft.jpg"
            alt="Commercial aircraft parked at boarding gate during ground turnaround servicing"
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              objectPosition: 'center',
              display: 'block',
            }}
          />
        </div>
      </section>

      {/* Core Fleet Metrics Strip */}
      <section className="stats-strip" aria-label="Airport capacity overview">
        <div className="stat-cell">
          <span className="cat-icon-box cat-baggage" aria-hidden="true">
            <Plane size={20} />
          </span>
          <div>
            <div className="stat-value">{turnarounds}</div>
            <div className="stat-label">Scheduled aircraft</div>
          </div>
        </div>
        <div className="stat-cell">
          <span className="cat-icon-box cat-catering" aria-hidden="true">
            <MapPin size={20} />
          </span>
          <div>
            <div className="stat-value">{stands}</div>
            <div className="stat-label">Parking stands</div>
          </div>
        </div>
        <div className="stat-cell">
          <span className="cat-icon-box cat-fuel" aria-hidden="true">
            <Layers size={20} />
          </span>
          <div>
            <div className="stat-value">{tasks}</div>
            <div className="stat-label">Ground tasks</div>
          </div>
        </div>
        <div className="stat-cell">
          <span className="cat-icon-box cat-weather" aria-hidden="true">
            <Users size={20} />
          </span>
          <div>
            <div className="stat-value">{providers}</div>
            <div className="stat-label">Handling teams</div>
          </div>
        </div>
      </section>

      {/* Core Workflows */}
      <section aria-label="Explore capabilities" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <h2 className="slash-heading">
          <span className="slash-mark" aria-hidden="true" />
          <span>Core Operations &amp; Planning</span>
        </h2>

        <div className="action-grid-3">
          <div className="action-card">
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700 }}>Watch Live Operations</h3>
            <div className="action-card-body">
              <CardOperationsArt />
              <p style={{ margin: 0, fontSize: '13.5px', color: 'var(--text-secondary)' }}>
                Step through the airport clock in real time as stands clear and ground crews move between flights.
              </p>
            </div>
            <div>
              <button type="button" className="btn btn-sage btn-sm" onClick={() => onNavigate('operations')}>
                Open Operations Centre <ArrowRight size={15} />
              </button>
            </div>
          </div>

          <div className="action-card">
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700 }}>Cut Departure Delays</h3>
            <div className="action-card-body">
              <CardOptimizerArt />
              <p style={{ margin: 0, fontSize: '13.5px', color: 'var(--text-secondary)' }}>
                Run the CP-SAT Schedule Optimizer and compare delay savings before applying changes to live stands.
              </p>
            </div>
            <div>
              <button type="button" className="btn btn-sage btn-sm" onClick={() => onNavigate('optimizer')}>
                Open Optimizer <ArrowRight size={15} />
              </button>
            </div>
          </div>

          <div className="action-card">
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700 }}>Test Disruptions &amp; Weather</h3>
            <div className="action-card-body">
              <CardSimulatorArt />
              <p style={{ margin: 0, fontSize: '13.5px', color: 'var(--text-secondary)' }}>
                Simulate extra catering or fuel vehicles, truck outages, and dense fog holds with queue recovery.
              </p>
            </div>
            <div>
              <button type="button" className="btn btn-sage btn-sm" onClick={() => onNavigate('simulator')}>
                Open Simulator <ArrowRight size={15} />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Quick Scenario Shortcuts */}
      <section className="preset-strip" aria-label="Quick scenarios">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span className="cat-icon-box cat-fuel" aria-hidden="true">
            <SlidersHorizontal size={18} />
          </span>
          <div>
            <div style={{ fontSize: '14px', fontWeight: 700 }}>Jump straight into a live test</div>
            <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
              Try a pre-evaluated equipment upgrade or storm disruption without overwriting your active plan.
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
          <button
            type="button"
            className="chip-btn"
            onClick={() => onOpenPreset('equipment', 'catering_team4_plus1')}
          >
            <Truck size={15} color="#0F766E" />
            Add catering truck <ArrowRight size={14} />
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={() => onOpenPreset('weather', 'dense_fog')}
          >
            <CloudRain size={15} color="#4338CA" />
            Dense fog hold <ArrowRight size={14} />
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onNavigate('performance')}
          >
            Performance &amp; Insights <ArrowRight size={14} />
          </button>
        </div>
      </section>
    </>
  );
}
