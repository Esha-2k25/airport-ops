import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PerPushbackKPI, TaskInterval } from '../types/api';
import { aircraftStandLabel, friendlyTaskName, plainResourceName } from '../utils/plainText';

interface SingleAircraftTimelineProps {
  tasks: TaskInterval[];
  pushback?: PerPushbackKPI;
  aircraftList?: Array<{ taId: number; standId: number; lateMin?: number }>;
  selectedTaId?: number | null;
  onSelectTaId?: (taId: number) => void;
}

function getSlimBarColor(iv: TaskInterval, isAircraftLate: boolean): string {
  if (iv.is_pushback || iv.resource_type === 7) {
    return isAircraftLate ? 'var(--tl-late)' : 'var(--tl-pushback)';
  }
  if (iv.finish > iv.target) {
    return 'var(--tl-late)';
  }
  if (iv.resource_type === 0) {
    return 'var(--tl-standard)';
  }
  return 'var(--tl-service)';
}

export function SingleAircraftTimeline({
  tasks,
  pushback,
  aircraftList,
  selectedTaId,
  onSelectTaId,
}: SingleAircraftTimelineProps) {
  const [clickedTaskId, setClickedTaskId] = useState<number | null>(null);

  const orderedTasks = useMemo(
    () =>
      tasks
        .slice()
        .sort((a, b) => {
          if (a.is_pushback !== b.is_pushback) return a.is_pushback ? 1 : -1;
          return a.start - b.start || a.task_id - b.task_id;
        }),
    [tasks]
  );

  const windowBounds = useMemo(() => {
    if (orderedTasks.length === 0) return { min: 0, max: 60, span: 60 };
    const minStart = orderedTasks.reduce((acc, t) => Math.min(acc, t.release, t.start), Infinity);
    const maxFinish = orderedTasks.reduce(
      (acc, t) => Math.max(acc, t.finish, t.target),
      pushback?.T ?? 0
    );
    const minAligned = Math.max(0, Math.floor(minStart / 15) * 15);
    const maxAligned = Math.max(minAligned + 45, Math.ceil((maxFinish + 8) / 15) * 15);
    return { min: minAligned, max: maxAligned, span: maxAligned - minAligned };
  }, [orderedTasks, pushback]);

  const ticks = useMemo(() => {
    const step = windowBounds.span > 120 ? 30 : 15;
    const out: number[] = [];
    for (let m = windowBounds.min; m <= windowBounds.max; m += step) out.push(m);
    return out;
  }, [windowBounds]);

  const isAircraftLate = Boolean(pushback && pushback.orig_tardiness > 0);
  const currentIdx =
    aircraftList && selectedTaId != null
      ? aircraftList.findIndex((a) => a.taId === selectedTaId)
      : -1;
  const selectedTask = orderedTasks.find((t) => t.task_id === clickedTaskId) ?? null;

  if (orderedTasks.length === 0) {
    return (
      <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
        No servicing plan steps are available yet. Run the best plan to view step timings.
      </p>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {aircraftList && onSelectTaId && selectedTaId != null && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <div>
            <div style={{ fontSize: '20px', fontWeight: 600 }}>
              {aircraftStandLabel(
                selectedTaId,
                pushback?.stand_id ?? aircraftList[currentIdx]?.standId
              )}
            </div>
            {pushback && (
              <div style={{ fontSize: '15px', color: 'var(--text-secondary)' }}>
                Target departure <span className="time-col">{pushback.T} min</span> · Planned{' '}
                <span className="time-col">{pushback.P} min</span> ·{' '}
                <span
                  style={{
                    color: pushback.orig_tardiness > 0 ? 'var(--warn-text)' : 'var(--success)',
                    fontWeight: 600,
                  }}
                >
                  {pushback.orig_tardiness > 0 ? `${pushback.orig_tardiness} min late` : 'On time'}
                </span>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Previous aircraft"
              disabled={currentIdx <= 0}
              onClick={() => {
                setClickedTaskId(null);
                onSelectTaId(aircraftList[currentIdx - 1].taId);
              }}
            >
              <ChevronLeft size={16} />
              Prev
            </button>
            <select
              aria-label="Choose aircraft"
              className="select select-sm"
              value={selectedTaId}
              onChange={(e) => {
                setClickedTaskId(null);
                onSelectTaId(Number(e.target.value));
              }}
            >
              {aircraftList.map((a) => (
                <option key={a.taId} value={a.taId}>
                  {aircraftStandLabel(a.taId, a.standId)}
                  {a.lateMin !== undefined
                    ? a.lateMin > 0
                      ? ` (${a.lateMin}m late)`
                      : ' (On time)'
                    : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Next aircraft"
              disabled={currentIdx < 0 || currentIdx >= aircraftList.length - 1}
              onClick={() => {
                setClickedTaskId(null);
                onSelectTaId(aircraftList[currentIdx + 1].taId);
              }}
            >
              Next
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      {/* Simple 4-color legend */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '20px',
          fontSize: '14px',
          color: 'var(--text-secondary)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ width: '14px', height: '6px', background: 'var(--tl-standard)', display: 'inline-block' }} />
          Passengers
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ width: '14px', height: '6px', background: 'var(--tl-service)', display: 'inline-block' }} />
          Ground service
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ width: '14px', height: '6px', background: 'var(--tl-pushback)', display: 'inline-block' }} />
          Push-back (on time)
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ width: '14px', height: '6px', background: 'var(--tl-late)', display: 'inline-block' }} />
          Past target time
        </span>
      </div>

      {/* Time Header */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '190px 115px minmax(0, 1fr)',
          alignItems: 'center',
          padding: '10px 0',
          borderTop: '1px solid var(--border-divider)',
          borderBottom: '1px solid var(--border-divider)',
          fontSize: '14px',
          fontWeight: 600,
          color: 'var(--text-secondary)',
        }}
      >
        <div>Step</div>
        <div style={{ textAlign: 'right', paddingRight: '16px' }}>Window</div>
        <div style={{ position: 'relative', height: '20px' }}>
          {ticks.map((m) => {
            const leftPct = ((m - windowBounds.min) / windowBounds.span) * 100;
            return (
              <span
                key={m}
                className="time-col"
                style={{
                  position: 'absolute',
                  left: `${leftPct}%`,
                  transform: leftPct > 90 ? 'translateX(-100%)' : leftPct > 5 ? 'translateX(-50%)' : 'none',
                  fontSize: '13px',
                  color: 'var(--text-muted)',
                }}
              >
                {m}m
              </span>
            );
          })}
        </div>
      </div>

      {/* Labels 100% outside slim bars */}
      <div>
        {orderedTasks.map((iv) => {
          const leftPct = Math.max(0, ((iv.start - windowBounds.min) / windowBounds.span) * 100);
          const widthPct = Math.max(1.2, ((iv.finish - iv.start) / windowBounds.span) * 100);
          const targetPct = ((iv.target - windowBounds.min) / windowBounds.span) * 100;
          const barColor = getSlimBarColor(iv, isAircraftLate);
          const isClicked = clickedTaskId === iv.task_id;

          return (
            <div
              key={iv.task_id}
              style={{
                display: 'grid',
                gridTemplateColumns: '190px 115px minmax(0, 1fr)',
                alignItems: 'center',
                padding: '9px 0',
                borderBottom: '1px solid var(--border-divider)',
                background: isClicked ? 'var(--accent-tint)' : 'transparent',
              }}
            >
              <div style={{ fontWeight: iv.is_pushback ? 600 : 400, paddingRight: '12px' }}>
                {friendlyTaskName(iv.name)}
              </div>

              <div
                className="time-col"
                style={{
                  textAlign: 'right',
                  paddingRight: '16px',
                  fontSize: '14px',
                  color: 'var(--text-secondary)',
                }}
              >
                {iv.start}–{iv.finish} min
              </div>

              <div style={{ position: 'relative', height: '18px' }}>
                {targetPct >= 0 && targetPct <= 100 && (
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      left: `${targetPct}%`,
                      top: '-9px',
                      bottom: '-9px',
                      width: '1px',
                      background: 'var(--border-strong)',
                      pointerEvents: 'none',
                    }}
                  />
                )}
                <button
                  type="button"
                  onClick={() => setClickedTaskId(iv.task_id === clickedTaskId ? null : iv.task_id)}
                  aria-label={`${friendlyTaskName(iv.name)} from ${iv.start} to ${iv.finish} minutes`}
                  title={`${friendlyTaskName(iv.name)} (${iv.start}–${iv.finish} min)`}
                  style={{
                    position: 'absolute',
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    top: '4px',
                    height: '10px',
                    borderRadius: '2px',
                    border: 'none',
                    background: barColor,
                    cursor: 'pointer',
                    padding: 0,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {selectedTask && (
        <div
          style={{
            padding: '12px 16px',
            background: 'var(--bg-tint)',
            borderLeft: '3px solid var(--accent)',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <span>
            <strong>{friendlyTaskName(selectedTask.name)}</strong>:{' '}
            {selectedTask.required_units > 0
              ? `${selectedTask.required_units} × ${plainResourceName(selectedTask.sp, selectedTask.resource_type)}`
              : `Provider ${selectedTask.sp} cabin crew`}{' '}
            ·{' '}
            <span className="time-col">
              {selectedTask.start}–{selectedTask.finish} min ({selectedTask.duration} min)
            </span>
          </span>
          <button type="button" className="link-action" onClick={() => setClickedTaskId(null)}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
