const PLAIN_RESOURCE_NAMES: Record<number, string> = {
  0: 'cabin crew',
  1: 'baggage loader',
  2: 'cabin cleaning crew',
  3: 'catering truck',
  4: 'fuel vehicle',
  5: 'water truck',
  6: 'toilet truck',
  7: 'push-back tractor',
};

const AIRCRAFT_MODEL_NAMES: Record<string, string> = {
  A320: 'Airbus A320',
  B738: 'Boeing 737-800',
  A321: 'Airbus A321',
  A330: 'Airbus A330',
  A350: 'Airbus A350',
};

const TASK_DISPLAY_NAME: Record<string, string> = {
  deboarding: 'Passenger exit',
  'unloading baggage': 'Unload baggage',
  'loading baggage': 'Load baggage',
  'cleaning cabin': 'Clean cabin',
  catering: 'Catering service',
  fuelling: 'Refuel aircraft',
  'change water': 'Potable water',
  'toilet services': 'Toilet service',
  boarding: 'Passenger boarding',
  'push-back': 'Push-back',
};

export function friendlyTaskName(name: string): string {
  const key = name.trim().toLowerCase();
  return TASK_DISPLAY_NAME[key] ?? name;
}

export function indefiniteArticleForNumber(n: number): 'a' | 'an' {
  const absInt = Math.abs(Math.round(n));
  if (absInt === 8 || absInt === 11 || absInt === 18) return 'an';
  const s = String(absInt);
  if (s.startsWith('8')) return 'an';
  return 'a';
}

export function plainResourceName(sp: number, resourceType: number): string {
  const equip = PLAIN_RESOURCE_NAMES[resourceType] ?? 'equipment unit';
  return `Provider ${sp} ${equip}`;
}

export function aircraftStandLabel(taId: number, standId?: number | null): string {
  const base = `Aircraft ${String(taId).padStart(2, '0')}`;
  if (standId !== undefined && standId !== null && standId > 0) {
    return `${base} · Stand ${standId}`;
  }
  return base;
}

export function formatAircraftCode(code: string): string {
  return AIRCRAFT_MODEL_NAMES[code.trim().toUpperCase()] ?? code;
}

export function formatLastRun(iso: string | null | undefined): string {
  if (!iso) return 'Not run yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function toPlainText(raw: string | null | undefined): string {
  if (!raw) return '';
  let text = String(raw);

  // Metric & solver phrases
  text = text.replace(/mean P\(late\)\s*=\s*([0-9]*\.?[0-9]+)/gi, (_m, val) => {
    const pct = Math.round(Number(val) * 100);
    return `On average each aircraft has ${indefiniteArticleForNumber(pct)} ${pct}% chance of leaving late`;
  });
  text = text.replace(/\b(a|an)\s+(\d+)%/gi, (_m, _art, numStr) => {
    const num = Number(numStr);
    return `${indefiniteArticleForNumber(num)} ${numStr}%`;
  });
  text = text.replace(/\bP\(late\)\b/gi, 'chance of leaving late');
  text = text.replace(/total original-target tardiness\s*=?\s*/gi, 'Combined late minutes ');
  text = text.replace(/total mean tardiness\s*=?\s*/gi, 'average combined late minutes ');
  text = text.replace(/total tardiness/gi, 'Combined late minutes');
  text = text.replace(/delta_tardiness\s*=\s*(-?\d+)\s*min/gi, '$1 min change');
  text = text.replace(/\btardiness\b/gi, 'late minutes');

  // Resource codes
  text = text.replace(/SP(\d+)\s*\/\s*type(\d+)/gi, (_m, sp, rt) =>
    plainResourceName(Number(sp), Number(rt))
  );
  text = text.replace(/\bSP(\d+)\b/gi, 'Provider $1');

  // Forbidden terms
  text = text.replace(/greedy\s*=\s*INFEASIBLE\s*:?\s*/gi, "The standard planner couldn't build a plan: ");
  text = text.replace(/cpsat\s*=\s*INFEASIBLE\s*:?\s*/gi, "The optimizer couldn't build a valid plan: ");
  text = text.replace(/\bINFEASIBLE\b/gi, 'not possible with current limits');
  text = text.replace(/\bFEASIBLE\b/gi, 'valid');
  text = text.replace(/\bOPTIMAL\b/gi, 'best possible');
  text = text.replace(/CP-SAT/gi, 'smart planner');
  text = text.replace(/\bgreedy\b/gi, 'standard planner');
  text = text.replace(/\bcritical path\b/gi, 'servicing sequence');
  text = text.replace(/\bpre-start\b/gi, 'before servicing starts');
  text = text.replace(/\bfrozen\b/gi, 'in-progress');
  text = text.replace(/\bpooled\b/gi, 'shared');
  text = text.replace(/\bbenchmark\b/gi, 'sample');
  text = text.replace(/\bseed\s*[=:]?\s*\d+\b/gi, '');
  text = text.replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
    'selected run'
  );
  text = text.replace(/\(\s*method\s*=[^)]*\)/gi, '');
  text = text.replace(/\s{2,}/g, ' ').replace(/\s+\./g, '.').trim();
  return text;
}

export interface PlainUserError {
  whatHappened: string;
  why: string;
  whatToDo: string;
}

export function formatUserError(raw: string | null | undefined): PlainUserError {
  const cleaned = toPlainText(raw);
  const lower = (raw ?? '').toLowerCase();

  if (lower.includes('would have no') || lower.includes('keep at least')) {
    return {
      whatHappened: 'That equipment setting would leave some aircraft without required service.',
      why: cleaned,
      whatToDo: 'Choose at least 1 available unit and try again.',
    };
  }

  if (lower.includes('capacity=0') || lower.includes('insufficient capacity')) {
    return {
      whatHappened: "The planner couldn't schedule all ground tasks.",
      why: cleaned || 'An equipment team has zero units available.',
      whatToDo: 'Keep at least 1 vehicle available in every active service team and try again.',
    };
  }

  if (lower.includes('horizon') || lower.includes('infeasible')) {
    return {
      whatHappened: "The planner couldn't fit every aircraft cleanly.",
      why: cleaned || 'Equipment limits or timing rules left no valid ordering.',
      whatToDo: 'Increase available vehicles in Test a change or shorten added delays and try again.',
    };
  }

  if (lower.includes('timed out') || lower.includes('failed to fetch') || lower.includes('network')) {
    return {
      whatHappened: 'Could not reach the planning service.',
      why: 'The local server was still starting or momentarily busy.',
      whatToDo: 'Wait a few seconds and click the button again.',
    };
  }

  return {
    whatHappened: 'The action did not finish as expected.',
    why: cleaned || 'An unexpected condition stopped this run.',
    whatToDo: 'Check your settings and try again.',
  };
}
