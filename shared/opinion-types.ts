import type { Reaction } from './types';

export type OpinionStance = 'support' | 'mixed' | 'oppose';
export type OpinionWorkaround = 'none' | 'compliance' | 'substitution' | 'evasion' | 'protest';

export interface OpinionPrediction {
  stance: OpinionStance;
  willComply: boolean;
  workaround: OpinionWorkaround;
}

export interface OpinionRequest {
  scenarioId: string;
  aKey: string;
  bKey: string;
  ctx?: Record<string, string | number>;
  reactions: Record<string, Reaction>;
  fresh?: boolean;
  mock?: boolean;
}

export interface OpinionModel {
  key: string;
  model: string;
  code: string;
  rationale: string;
  train: { n: number; stanceCorrect: number };
  test: { n: number; stanceCorrect: number; complyCorrect: number };
  baseline: { stance: 'support' | 'mixed' | 'oppose'; correct: number }; // majority-class guess scored on the held-out set
  named: Record<string, { predicted: 'support' | 'mixed' | 'oppose'; actual: 'support' | 'mixed' | 'oppose'; heldOut: boolean }>;
  crowd: {
    stance: string;
    comply: string;
    workaround?: string;
    counts: { support: number; mixed: number; oppose: number; wontComply: number };
  };
  execMs?: number;
  runtimeErrors: number;
  ms: number;
  inputTokens: number;
  outputTokens: number;
  cached?: boolean;
  mock?: boolean;
}

export type OpinionEvent =
  | { type: 'start'; model: string; train: number; test: number; saved?: boolean }
  | { type: 'delta'; text: string }
  | { type: 'done'; model: OpinionModel }
  | { type: 'error'; error: string };
