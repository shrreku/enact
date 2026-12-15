import type { OutcomeStatus } from './types';

export interface RunRule {
  id: string;
  clause: string;
  plain: string;
}

export interface Sample {
  index: number;
  name: string;
  occupation: string;
  locality: string;
  facts: string;
  before: OutcomeStatus;
  after: OutcomeStatus;
  changed: boolean;
  ruleIds: string[];
  text: string;
}

export interface RunRequest {
  scenarioId: string;
  baseKey: string;
  targetKey: string;
  ctx: Record<string, string | number>;
  paceMs?: number;
}

export type RunEvent =
  | {
      type: 'start';
      n: number;
      base: string;
      target: string;
      execMs: number;
      microsPerResident: number;
      rules: RunRule[];
    }
  | {
      type: 'batch';
      done: number;
      indices: number[];
      changed: number;
      ruleCounts: number[];
      samples: Sample[];
    }
  | {
      type: 'done';
      n: number;
      changed: number;
      execMs: number;
      ruleCounts: number[];
      rulesFired: number;
      rulesTotal: number;
    }
  | {
      type: 'error';
      error: string;
    };
