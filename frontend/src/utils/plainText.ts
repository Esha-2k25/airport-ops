/**
 * Human-friendly domain labels & translation helpers.
 * Preserves underlying `sp` (1..5) and `resource_type` (0..7) without exposing raw internal tokens.
 */

const PLAIN_RESOURCE_SINGULAR: Record<number, string> = {
  0: 'Cabin crew',
  1: 'Baggage loader',
  2: 'Cabin cleaning',
  3: 'Catering',
  4: 'Fuel vehicle',
  5: 'Water service',
  6: 'Lavatory service',
  7: 'Push-back tractor',
};

const PLAIN_RESOURCE_PLURAL: Record<number, string> = {
  0: 'cabin crews',
  1: 'baggage loaders',
  2: 'cleaning crews',
  3: 'catering trucks',
  4: 'fuel vehicles',
  5: 'water trucks',
  6: 'lavatory trucks',
  7: 'push-back tractors',
};

const TASK_DISPLAY_NAME: Record<string, string> = {
  deboarding: 'Passenger exit',
  'unloading baggage': 'Unload baggage',
  'loading baggage': 'Load baggage',
  'cleaning cabin': 'Clean cabin',
  catering: 'Catering service',
  fuelling: 'Refuel aircraft',
  'change water': 'Potable water',
  'toilet services': 'Lavatory service',
  boarding: 'Passenger boarding',
  'push-back': 'Push-back',
};

export function friendlyTaskName(name: string): string {
  const key = name.trim().toLowerCase();
  return TASK_DISPLAY_NAME[key] ?? name;
}

const ZONE_LABELS: Record<number, string> = {
  1: 'West Concourse',
  2: 'Central Concourse',
  3: 'East Concourse',
  4: 'South Concourse',
  5: 'Remote Apron',
};

export function zoneName(sp: number): string {
  return ZONE_LABELS[sp] ?? `Zone ${sp}`;
}

export function resourceTypeName(resourceType: number, plural = false): string {
  return (plural ? PLAIN_RESOURCE_PLURAL : PLAIN_RESOURCE_SINGULAR)[resourceType] ?? 'Equipment';
}

export function formatTeamLabel(sp: number, resourceType: number): string {
  const cat = PLAIN_RESOURCE_SINGULAR[resourceType] ?? 'Equipment';
  return `${cat} · ${zoneName(sp)}`;
}

export function aircraftStandLabel(taId: number, standId?: number | null): string {
  const base = `Aircraft ${String(taId).padStart(2, '0')}`;
  if (standId !== undefined && standId !== null && standId > 0) {
    return `${base} · Stand ${standId}`;
  }
  return base;
}

export function aircraftLabel(taId: number): string {
  return `Aircraft ${String(taId).padStart(2, '0')}`;
}

export function formatTimeOfDay(iso: string | null | undefined): string {
  if (!iso) return 'Not run yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatUserError(raw: string): { whatHappened: string; why: string; whatToDo: string } {
  const msg = raw || 'Something went wrong.';
  if (msg.toLowerCase().includes('fetch') || msg.toLowerCase().includes('network') || msg.toLowerCase().includes('timed out')) {
    return {
      whatHappened: 'Could not reach the planning service.',
      why: 'The local backend is still starting or briefly busy.',
      whatToDo: 'Wait a few seconds and try again.',
    };
  }
  if (msg.toLowerCase().includes('infeasible') || msg.toLowerCase().includes('zero') || msg.toLowerCase().includes('capacity')) {
    return {
      whatHappened: 'This configuration cannot complete all aircraft within the window.',
      why: msg,
      whatToDo: 'Keep at least 1 vehicle per active team or extend the turnaround window.',
    };
  }
  return {
    whatHappened: 'The requested action could not be completed.',
    why: msg,
    whatToDo: 'Adjust the selected inputs and try again.',
  };
}
