import { useEffect, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { api } from '../api/client';
import type { HistoricalInsightsResponse } from '../types/api';

export function InsightsPage() {
  const [data, setData] = useState<HistoricalInsightsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getHistoricalInsights()
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load historical insights');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) return <div className="panel">Loading historical turnaround insights...</div>;
  if (error || !data) {
    return (
      <div className="notice danger" role="alert">
        <AlertCircle size={16} strokeWidth={1.5} />
        <span>{error ?? 'Historical insights unavailable'}</span>
      </div>
    );
  }

  const maxBucket = Math.max(1, ...Object.values(data.duration_distribution_buckets));

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Historical turnaround insights</h1>
          <p className="page-subtitle">
            Descriptive statistics computed directly from the Mendeley 20-stand turnaround CSV dataset ({data.attribution}).
          </p>
        </div>
      </div>

      <div className="notice">
        <AlertCircle size={16} strokeWidth={1.5} />
        <span>{data.context_note}</span>
      </div>

      <section className="metric-strip" aria-label="Historical turnaround summary">
        <div className="metric-cell">
          <span className="metric-label">Turnaround records</span>
          <span className="metric-value">{data.record_count.toLocaleString()}</span>
          <span className="metric-detail">Across {data.stand_count} airport stands</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Mean turnaround</span>
          <span className="metric-value">{data.overall.mean_minutes} min</span>
          <span className="metric-detail">Range: {data.overall.min_minutes}–{data.overall.max_minutes} min</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Median turnaround</span>
          <span className="metric-value" style={{ color: 'var(--accent)' }}>
            {data.overall.median_minutes} min
          </span>
          <span className="metric-detail">P10: {data.overall.p10_minutes} min · P90: {data.overall.p90_minutes} min</span>
        </div>
      </section>

      <div className="split-2">
        {/* Aircraft type comparison */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Turnaround duration by aircraft type</h2>
            <span className="panel-meta">{data.by_aircraft_type.length} aircraft types observed</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Aircraft type</th>
                  <th className="right">Records</th>
                  <th className="right">Mean</th>
                  <th className="right">Median</th>
                  <th className="right">Min</th>
                  <th className="right">Max</th>
                </tr>
              </thead>
              <tbody>
                {data.by_aircraft_type.map((ac) => (
                  <tr key={ac.aircraft_type}>
                    <td className="mono" style={{ fontWeight: 500 }}>{ac.aircraft_type}</td>
                    <td className="right mono">{ac.count.toLocaleString()}</td>
                    <td className="right mono">{ac.mean_minutes} min</td>
                    <td className="right mono">{ac.median_minutes} min</td>
                    <td className="right mono">{ac.min_minutes} min</td>
                    <td className="right mono">{ac.max_minutes} min</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Duration distribution & body class */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <section className="panel">
            <div className="panel-header">
              <h2 className="panel-title">Duration distribution (minutes)</h2>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {Object.entries(data.duration_distribution_buckets).map(([bucket, count]) => {
                const pct = Math.round((count / maxBucket) * 100);
                const share = ((count / data.record_count) * 100).toFixed(1);
                return (
                  <div
                    key={bucket}
                    style={{ display: 'grid', gridTemplateColumns: '64px 1fr 110px', alignItems: 'center', gap: '10px' }}
                  >
                    <span className="mono" style={{ fontSize: '12px' }}>{bucket}m</span>
                    <div style={{ height: '14px', background: 'var(--bg-rail)', borderRadius: '3px', overflow: 'hidden' }}>
                      <div style={{ width: `${pct}%`, height: '100%', background: 'var(--accent)' }} />
                    </div>
                    <span className="mono" style={{ fontSize: '12px', textAlign: 'right' }}>
                      {count.toLocaleString()} ({share}%)
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2 className="panel-title">Body class breakdown</h2>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Body class</th>
                    <th className="right">Records</th>
                    <th className="right">Mean</th>
                    <th className="right">Median</th>
                  </tr>
                </thead>
                <tbody>
                  {data.by_body_class.map((bc) => (
                    <tr key={bc.body_class}>
                      <td>{bc.body_class}</td>
                      <td className="right mono">{bc.count.toLocaleString()}</td>
                      <td className="right mono">{bc.mean_minutes} min</td>
                      <td className="right mono">{bc.median_minutes} min</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
