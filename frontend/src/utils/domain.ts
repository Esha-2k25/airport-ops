export const RESOURCE_TYPE_LABELS: Record<number, string> = {
  0: 'Cabin / passenger crew',
  1: 'Baggage loader',
  2: 'Cabin cleaning crew',
  3: 'Catering truck',
  4: 'Fuel vehicle',
  5: 'Potable water truck',
  6: 'Toilet service truck',
  7: 'Push-back tractor',
};

export const SHORT_RESOURCE_LABELS: Record<number, string> = {
  0: 'No equipment',
  1: 'Baggage',
  2: 'Cleaning',
  3: 'Catering',
  4: 'Fuel',
  5: 'Water',
  6: 'Toilet',
  7: 'Push-back',
};

export const PROFILE_LABELS: Record<string, string> = {
  default: 'Normal equipment availability',
  tight: 'Limited equipment availability',
  loose: 'Additional equipment availability',
  shortage: 'Fuel equipment shortage (Provider 2)',
};

export const JOB_TYPE_TITLES: Record<string, string> = {
  schedule: 'Servicing schedule completed',
  bottleneck: 'Equipment analysis completed',
  recovery: 'Disruption recovery completed',
  risk_simulation: 'Delay risk analysis completed',
};

export const RESOURCE_COLORS: Record<number, string> = {
  0: 'var(--op-0)',
  1: 'var(--op-1)',
  2: 'var(--op-2)',
  3: 'var(--op-3)',
  4: 'var(--op-4)',
  5: 'var(--op-5)',
  6: 'var(--op-6)',
  7: 'var(--op-7)',
};

export const PROVIDER_IDS = [1, 2, 3, 4, 5] as const;
export const EQUIPMENT_TYPES = [1, 2, 3, 4, 5, 6, 7] as const;

export const DEFAULT_POOL_CAPACITY: Record<number, number> = {
  1: 3,
  2: 2,
  3: 2,
  4: 2,
  5: 1,
  6: 1,
  7: 2,
};

export function aircraftLabel(taId: number): string {
  return `Aircraft ${String(taId).padStart(2, '0')}`;
}

export function formatMinutes(m: number | null | undefined): string {
  if (m === null || m === undefined || Number.isNaN(m)) return '—';
  return `${m} min`;
}

export function formatRelTime(m: number | null | undefined): string {
  if (m === null || m === undefined || Number.isNaN(m)) return '—';
  return `${m} min`;
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function statusTagClass(status: string | boolean): string {
  if (status === true) return 'ok';
  if (status === false) return 'danger';
  const s = status.toUpperCase();
  if (s === 'OPTIMAL' || s === 'SUCCEEDED' || s === 'COMPLETED' || s === 'PASSED') return 'ok';
  if (s === 'FEASIBLE' || s === 'RUNNING' || s === 'QUEUED' || s === 'PARTIAL') return 'accent';
  if (s === 'WARNING' || s === 'UNKNOWN') return 'warn';
  if (s === 'FAILED' || s === 'INFEASIBLE' || s === 'HORIZON_EXHAUSTED' || s === 'CRITICAL') return 'danger';
  return '';
}
