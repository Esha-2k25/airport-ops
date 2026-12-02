import { useMemo, useState } from 'react';
import type { TaskInterval } from '../types/api';
import { aircraftStandLabel, formatTeamLabel, friendlyTaskName } from '../utils/plainText';
import { formatDuration } from '../utils/timeFormat';

interface SingleAircraftTimelineProps {
  tasks: TaskInterval[];
  originMin: number;
  relativeMode: boolean;
  targetMin?: number | null;
  plannedPushbackStart?: number | null;
  simTimeMin?: number | null;
  emptyLabel?: string;
  predecessorsByTask?: Map<number, number[]>;
  taskByIdName?: Map<number, string>;
  competingByTask?: Map<number, number[]>;
}

function getBarColor(iv: TaskInterval, targetMin?: number | null): string {
  if (iv.is_pushback || iv.resource_type === 7) {
    if (targetMin !== null && targetMin !== undefined && iv.start > targetMin) {
      return 'var(--tl-late)';
    }
    return 'var(--tl-pushback)';
  }
  if (iv.resource_type === 0) return 'var(--tl-standard)';
  return 'var(--tl-service)';
}

export function SingleAircraftTimeline({
  tasks,
  originMin,
  relativeMode,
  targetMin,
  simTimeMin,
  emptyLabel = 'No servicing schedule intervals available.',
  predecessorsByTask,
  taskByIdName,
  competingByTask,
}: SingleAircraftTimelineProps) {
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);

  const ordered = useMemo(
    () =>
      tasks
        .slice()
        .sort((a, b) => {
          if (a.is_pushback !== b.is_pushback) return a.is_pushback ? 1 : -1;
          return a.start - b.start || a.task_id - b.task_id;
        }),
    [tasks]
  );

  const origin = relativeMode ? originMin : 0;

  const domain = useMemo(() => {
    if (ordered.length === 0) return { min: 0, max: 60, span: 60 };
    let lo = 0;
    let hi = 45;
    for (const t of ordered) {
      lo = Math.min(lo, t.start - origin, t.release - origin);
      hi = Math.max(hi, t.finish - origin);
    }
    if (targetMin !== null && targetMin !== undefined) {
      hi = Math.max(hi, targetMin - origin);
      lo = Math.min(lo, targetMin - origin);
    }
    const minAligned = Math.floor(lo / 10) * 10;
    const maxAligned = Math.max(minAligned + 40, Math.ceil((hi + 8) / 10) * 10);
    return { min: minAligned, max: maxAligned, span: Math.max(10, maxAligned - minAligned) };
  }, [ordered, origin, targetMin]);

  const ticks = useMemo(() => {
    const step = domain.span > 160 ? 30 : domain.span > 80 ? 20 : 10;
    const out: number[] = [];
    for (let v = domain.min; v <= domain.max; v += step) out.push(v);
    return out;
  }, [domain]);

  const toPct = (val: number) => ((val - domain.min) / domain.span) * 100;

  const targetRelPct =
    targetMin !== null && targetMin !== undefined ? toPct(targetMin - origin) : null;
  const simRelPct =
    simTimeMin !== null && simTimeMin !== undefined
      ? toPct(simTimeMin - origin)
      : null;

  const selectedTask = ordered.find((t) => t.task_id === selectedTaskId) ?? null;

  if (ordered.length === 0) {
    return <p style={{ margin: 0, color: 'var(--text-secondary)' }}>{emptyLabel}</p>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Legend */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', fontSize: '12px', color: 'var(--text-secondary)' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '12px', height: '8px', borderRadius: '3px', background: 'var(--tl-standard)' }} />
          Passengers
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '12px', height: '8px', borderRadius: '3px', background: 'var(--tl-service)' }} />
          Ground servicing
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '12px', height: '8px', borderRadius: '3px', background: 'var(--tl-pushback)' }} />
          Push-back (on target)
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '12px', height: '8px', borderRadius: '3px', background: 'var(--tl-late)' }} />
          Push-back past target
        </span>
        {targetRelPct !== null && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '2px', height: '12px', borderLeft: '2px dashed var(--amber-warn)' }} />
            Target departure ({relativeMode && targetMin !== null && targetMin !== undefined ? `+${targetMin - originMin}m` : `${targetMin}m`})
          </span>
        )}
      </div>

      {/* Shared aligned grid */}
      <div style={{ overflowX: 'auto' }}>
        <div style={{ minWidth: '640px', display: 'flex', flexDirection: 'column' }}>
          {/* Axis Header */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '170px 120px minmax(320px, 1fr)',
              gap: '12px',
              padding: '6px 0 8px 0',
              borderBottom: '1px solid var(--border-strong)',
              fontSize: '12px',
              fontWeight: 600,
              color: 'var(--text-secondary)',
            }}
          >
            <span>Activity</span>
            <span>Window · Dur</span>
            <div style={{ position: 'relative', height: '18px' }}>
              {ticks.map((tk) => {
                const pct = toPct(tk);
                const xform =
                  pct >= 93 ? 'translateX(-100%)' : pct <= 5 ? 'translateX(0%)' : 'translateX(-50%)';
                return (
                  <span
                    key={tk}
                    className="mono"
                    style={{
                      position: 'absolute',
                      left: `${pct}%`,
                      transform: xform,
                      fontSize: '11px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {relativeMode ? (tk >= 0 ? `+${tk}m` : `${tk}m`) : `${tk}m`}
                  </span>
                );
              })}
            </div>
          </div>

          {/* Task Rows */}
          {ordered.map((iv) => {
            const relStart = iv.start - origin;
            const relFinish = iv.finish - origin;
            const leftPct = Math.max(0, Math.min(100, toPct(relStart)));
            const rightPct = Math.max(leftPct, Math.min(100, toPct(relFinish)));
            const widthPct = Math.max(0.6, rightPct - leftPct);
            const isNarrow = widthPct < 10;
            const barColor = getBarColor(iv, targetMin);
            const isSelected = selectedTaskId === iv.task_id;
            const preds = predecessorsByTask?.get(iv.task_id) ?? [];

            return (
              <div
                key={iv.task_id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '170px 120px minmax(320px, 1fr)',
                  gap: '12px',
                  alignItems: 'center',
                  padding: '7px 0',
                  borderBottom: '1px solid var(--border-subtle)',
                  background: isSelected ? 'var(--sage-soft)' : 'transparent',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '13.5px', fontWeight: iv.is_pushback ? 700 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {friendlyTaskName(iv.name)}
                  </div>
                  <div style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                    {formatTeamLabel(iv.sp, iv.resource_type)}
                    {preds.length > 0 ? ` · after ${preds.length}` : ''}
                  </div>
                </div>

                <div className="mono" style={{ fontSize: '12px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                  {relStart >= 0 && relativeMode ? `+${relStart}` : relStart}–{relFinish >= 0 && relativeMode ? `+${relFinish}` : relFinish}m ·{' '}
                  <strong>{iv.duration}m</strong>
                </div>

                <div style={{ position: 'relative', height: '24px', background: 'rgba(216, 208, 194, 0.22)', borderRadius: '4px' }}>
                  {ticks.map((tk) => (
                    <span
                      key={tk}
                      style={{
                        position: 'absolute',
                        left: `${toPct(tk)}%`,
                        top: 0,
                        bottom: 0,
                        borderLeft: '1px solid rgba(216, 208, 194, 0.5)',
                        pointerEvents: 'none',
                      }}
                    />
                  ))}

                  {targetRelPct !== null && targetRelPct >= 0 && targetRelPct <= 100 && (
                    <span
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        left: `${targetRelPct}%`,
                        top: -2,
                        bottom: -2,
                        borderLeft: '2px dashed var(--amber-warn)',
                        zIndex: 2,
                        pointerEvents: 'none',
                      }}
                    />
                  )}

                  {simRelPct !== null && simRelPct >= 0 && simRelPct <= 100 && (
                    <span
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        left: `${simRelPct}%`,
                        top: -2,
                        bottom: -2,
                        borderLeft: '2px solid var(--olive-primary)',
                        zIndex: 3,
                        pointerEvents: 'none',
                      }}
                    />
                  )}

                  <button
                    type="button"
                    aria-label={`${friendlyTaskName(iv.name)}: ${iv.duration} minutes, window ${relStart} to ${relFinish}`}
                    title={`${friendlyTaskName(iv.name)} · ${iv.duration} min (${formatTeamLabel(iv.sp, iv.resource_type)})`}
                    onClick={() => setSelectedTaskId(isSelected ? null : iv.task_id)}
                    style={{
                      position: 'absolute',
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                      top: '3px',
                      height: '18px',
                      borderRadius: '4px',
                      border: isSelected ? '2px solid var(--text-primary)' : '0',
                      background: barColor,
                      color: '#fff',
                      fontSize: '11px',
                      fontWeight: 600,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: isNarrow ? 0 : '0 4px',
                      cursor: 'pointer',
                      zIndex: 4,
                      overflow: 'hidden',
                    }}
                  >
                    {!isNarrow && `${iv.duration}m`}
                  </button>

                  {isNarrow && (
                    <span
                      className="mono"
                      style={{
                        position: 'absolute',
                        left: `calc(${rightPct}% + 5px)`,
                        top: '4px',
                        fontSize: '11px',
                        color: 'var(--text-primary)',
                        fontWeight: 600,
                        pointerEvents: 'none',
                      }}
                    >
                      {iv.duration}m
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected task detail inspection */}
      {selectedTask && (
        <div className="card-raised" style={{ fontSize: '13px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <strong>
              {friendlyTaskName(selectedTask.name)} ({formatTeamLabel(selectedTask.sp, selectedTask.resource_type)} ·{' '}
              {selectedTask.required_units} unit{selectedTask.required_units === 1 ? '' : 's'})
            </strong>
            <span className="mono">
              Duration {formatDuration(selectedTask.duration)} · Window {selectedTask.start}–{selectedTask.finish}m
            </span>
          </div>
          <div style={{ color: 'var(--text-secondary)' }}>
            Prerequisites:{' '}
            {(predecessorsByTask?.get(selectedTask.task_id) ?? []).length === 0
              ? 'None (available immediately after arrival)'
              : (predecessorsByTask?.get(selectedTask.task_id) ?? [])
                  .map((pid) => taskByIdName?.get(pid) ?? `Step ${pid}`)
                  .join(', ')}
          </div>
          {(competingByTask?.get(selectedTask.task_id) ?? []).length > 0 && (
            <div style={{ color: 'var(--amber-warn)' }}>
              Active team overlap while waiting:{' '}
              {(competingByTask?.get(selectedTask.task_id) ?? []).slice(0, 4).map((ta) => aircraftStandLabel(ta)).join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
