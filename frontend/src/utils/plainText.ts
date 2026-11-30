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

export function toPlainText(raw: string | null | undefined): string {
  if (!raw) return '';
  let text = String(raw);

  // Specific metric phrases
  text = text.replace(
    /mean P\(late\)\s*=\s*([0-9]*\.?[0-9]+)/gi,
    (_m, val) => `On average each aircraft has an ${Math.round(Number(val) * 100)}% chance of leaving late`
  );
  text = text.replace(/\bP\(late\)\b/gi, 'chance of leaving late');
  text = text.replace(/total original-target tardiness\s*=?\s*/gi, 'Combined late minutes ');
  text = text.replace(/total mean tardiness\s*=?\s*/gi, 'average combined late minutes ');
  text = text.replace(/total tardiness/gi, 'Combined late minutes');
  text = text.replace(/delta_tardiness\s*=\s*(-?\d+)\s*min/gi, '$1 min change');
  text = text.replace(/\btardiness\b/gi, 'late minutes');

  // Resource codes: SP2/type4 -> Provider 2 fuel vehicle
  text = text.replace(/SP(\d+)\s*\/\s*type(\d+)/gi, (_m, sp, rt) =>
    plainResourceName(Number(sp), Number(rt))
  );
  text = text.replace(/\bSP(\d+)\b/gi, 'Provider $1');

  // Solver & feasibility jargon
  text = text.replace(/greedy\s*=\s*INFEASIBLE\s*:?\s*/gi, "The standard planner couldn't build a plan: ");
  text = text.replace(/cpsat\s*=\s*INFEASIBLE\s*:?\s*/gi, "The optimizer couldn't build a valid plan: ");
  text = text.replace(/INFEASIBLE/gi, 'not possible with current limits');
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

  // Clean solver trailing parentheticals like "(method=..., status=...)"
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

  if (lower.includes('capacity=0') || lower.includes('insufficient capacity')) {
    const match = cleaned.match(/(Provider \d+ [^:()]+)[^.]*?requires \d+, capacity=0/i);
    const pool = match ? match[1] : 'One of the required service teams';
    return {
      whatHappened: "The planner couldn't schedule all ground tasks.",
      why: `${pool} has no vehicles available, so aircraft needing that service cannot finish.`,
      whatToDo: 'Keep at least 1 vehicle available in every active service team and try again.',
    };
  }

  if (lower.includes('horizon') || lower.includes('infeasible')) {
    return {
      whatHappened: "The planner couldn't fit every aircraft cleanly.",
      why: cleaned || 'Equipment limits or timing rules left no valid ordering.',
      whatToDo: 'Increase available vehicles in What-if or remove conflicting delays and run again.',
    };
  }

  if (lower.includes('timed out') || lower.includes('failed to fetch') || lower.includes('network')) {
    return {
      whatHappened: 'Could not reach the planning service.',
      why: 'The local server was still starting up or momentarily busy.',
      whatToDo: 'Wait a few seconds and click the button again.',
    };
  }

  return {
    whatHappened: 'The action did not finish as expected.',
    why: cleaned || 'An unexpected condition stopped this run.',
    whatToDo: 'Check your settings and run the action again.',
  };
}
