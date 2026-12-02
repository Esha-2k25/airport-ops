/**
 * Shared duration & signed delta formatters across UI, charts, tooltips, and reports.
 * Rules:
 *   548 -> "9h 08m", 519 -> "8h 39m", 75 -> "1h 15m", 29 -> "29 min", 0 -> "0 min"
 *   10.7 -> "10 min 42 sec", > 24h stays in hours+min ("25h 05m"), null/NaN -> "Unavailable"
 */

export function formatDuration(minutes: number | null | undefined, compact = false): string {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes) || !Number.isFinite(minutes)) {
    return 'Unavailable';
  }
  const neg = minutes < 0;
  const abs = Math.abs(minutes);

  if (abs === 0) return '0 min';

  if (abs < 60) {
    const wholeMin = Math.floor(abs);
    const frac = abs - wholeMin;
    if (frac >= 0.02 && Math.abs(abs - Math.round(abs)) > 0.05) {
      const secs = Math.round(frac * 60);
      if (secs > 0 && secs < 60 && !compact) {
        return `${neg ? '-' : ''}${wholeMin} min ${secs} sec`;
      }
    }
    const r = Math.round(abs);
    return `${neg ? '-' : ''}${r} min`;
  }

  const totalWholeMin = Math.round(abs);
  const hours = Math.floor(totalWholeMin / 60);
  const mins = totalWholeMin % 60;
  const padM = String(mins).padStart(2, '0');
  return `${neg ? '-' : ''}${hours}h ${padM}m`;
}

export function formatSignedDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes) || !Number.isFinite(minutes)) {
    return 'Unavailable';
  }
  if (Math.abs(minutes) < 0.05) return '0 min';
  const sign = minutes > 0 ? '+' : '-';
  return `${sign}${formatDuration(Math.abs(minutes))}`;
}

export function formatAxisHourLabel(minutes: number): string {
  if (minutes === 0) return '0m';
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const h = minutes / 60;
  return Number.isInteger(h) ? `${h}h` : `${Math.floor(minutes / 60)}h ${Math.round(minutes % 60)}m`;
}

export function formatClockMinute(minutes: number): string {
  if (minutes < 0) return `-${formatDuration(Math.abs(minutes), true)}`;
  return `${Math.round(minutes)}m`;
}
