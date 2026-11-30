import { useEffect, useState } from 'react';
import { AlertCircle, Info } from 'lucide-react';
import { api } from '../api/client';
import type { HistoricalInsightsResponse } from '../types/api';

export function HistoricalPage() {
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
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load historical data');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) return <div className="panel">Loading historical turnaround reference data...</div>;
  if (error || !data) {
    return (
      <div className="notice danger" role="alert">
        <AlertCircle size={16} strokeWidth={1.5} />
        <span>{error ?? 'Historical turnaround statistics unavailable'}</span>
      </div>
    );
  }

  const maxBucket = Math.max(1, ...Object.values(data.duration_distribution_buckets));

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Historical Data</h1>
          <p className="page-subtitle">
            Reference turnaround statistics from an external 20-stand airport dataset ({data.record_count.toLocaleString()} observed turnarounds).
          </p>
        </div>
      </div>

      <div className="notice info">
        <Info size={16} strokeWidth={1.5} style={{ flexShrink: 0, marginTop: '2px' }} />
        <span>
          <strong>Separate reference dataset:</strong> These historical figures come from the Mendeley 20-stand turnaround dataset (CC BY 4.0) for general context only. They are not merged with our 65-aircraft servicing benchmark and are not used to train machine-learning models or alter scheduling durations.
        </span>
      </div>

      <section className="metric-strip" aria-label="Historical turnaround overview">
        <div className="metric-cell">
          <span className="metric-label">Observed turnarounds</span>
          <span className="metric-value">{data.record_count.toLocaleString()}</span>
          <span className="metric-detail">Across {data.stand_count} airport stands</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Average turnaround time</span>
          <span className="metric-value">{data.overall.mean_minutes} min</span>
          <span className="metric-detail">Range: {data.overall.min_minutes}–{data.overall.max_minutes} min</span>
        </div>
        <div className="metric-cell">
          <span className="metric-label">Typical (median) turnaround</span>
          <span className="metric-value" style={{ color: 'var(--bg-nav)' }}>
            {data.overall.median_minutes} min
          </span>
          <span className="metric-detail">80% finish between {data.overall.p10_minutes} and {data.overall.p90_minutes} min</span>
        </div>
      </section>

      <div className="split-2">
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Turnaround duration by aircraft category</h2>
            <span className="panel-meta">{data.by_aircraft_type.length} aircraft types</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Aircraft type</th>
                  <th className="right">Flights</th>
                  <th className="right">Mean</th>
                  <th className="right">Median</th>
                  <th className="right">Min</th>
                  <th className="right">Max</th>
                </tr>
              </thead>
              <tbody>
                {data.by_aircraft_type.map((ac) => (
                  <tr key={ac.aircraft_type}>
                    <td className="mono" style={{ fontWeight: 600 }}>{ac.aircraft_type}</td>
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

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <section className="panel">
            <div className="panel-header">
              <h2 className="panel-title">Turnaround duration distribution</h2>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {Object.entries(data.duration_distribution_buckets).map(([bucket, count]) => {
                const pct = Math.round((count / maxBucket) * 100);
                const share = ((count / data.record_count) * 100).toFixed(1);
                return (
                  <div
                    key={bucket}
                    style={{ display: 'grid', gridTemplateColumns: '68px 1fr 116px', alignItems: 'center', gap: '10px' }}
                  >
                    <span className="mono" style={{ fontSize: '12px' }}>{bucket}m</span>
                    <div style={{ height: '14px', background: 'var(--bg-subtle)', borderRadius: '4px', overflow: 'hidden' }}>
                      <div style={{ width: `${pct}%`, height: '100%', background: 'var(--bg-nav)' }} />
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
              <h2 className="panel-title">Narrow-body vs wide-body</h2>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Aircraft class</th>
                    <th className="right">Flights</th>
                    <th className="right">Mean</th>
                    <th className="right">Median</th>
                  </tr>
                </thead>
                <tbody>
                  {data.by_body_class.map((bc) => (
                    <tr key={bc.body_class}>
                      <td style={{ fontWeight: 500 }}>{bc.body_class}</td>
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
