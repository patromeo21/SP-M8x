export interface StepPLocks {
  /** Semitones (-24 to +24) */
  pitchOffset?: number;
  /** Hz (20 to 20000) */
  filterCutoff?: number;
  /** Q factor */
  resonance?: number;
  /** Milliseconds */
  decayMs?: number;
  /** Stereo pan (-1.0 to +1.0) */
  pan?: number;
  /** Aux send level (0.0 to 1.0) */
  fxSend?: number;
}

/** COND (step 6b: A:B and FILL only; a saved % becomes CHA on load, see condToCha.ts). */
export interface ConditionalTrig {
  /** e.g., "1:2", "2:4", "3:4" */
  cycleCondition?: string;
  /** Only triggers when live FILL button is held */
  fillOnly?: boolean;
}

export function validateConditionalTrig(value: unknown): value is ConditionalTrig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const trig = value as Record<string, unknown>;
  if (trig.fillOnly !== undefined && typeof trig.fillOnly !== 'boolean') return false;
  if (trig.cycleCondition !== undefined) {
    if (typeof trig.cycleCondition !== 'string') return false;
    const match = /^([1-9]\d*):([1-9]\d*)$/.exec(trig.cycleCondition);
    if (!match || Number(match[1]) > Number(match[2])) return false;
  }
  return true;
}

export interface EnhancedTrackerStep extends StepPLocks, ConditionalTrig {
  step: number;
  note: string | null;
  padId?: string | null; // Step sample-slot override (defaults to track/instrument)
  inst: string | null;
  vol: string | null;
  fx: string | null;
  tbl: string | null;
}