// Shared contract between server (compiler / swarm) and web (3D twin).

/** A synthetic resident. Scenario-specific fields live alongside the common ones. */
export interface Persona {
  id: string;
  name: string;
  age: number;
  occupation: string;
  archetype: string;
  locality: string;
  group: string; // district / state: the unit one swarm worker covers
  lon: number;
  lat: number;
  monthlyIncomeINR: number;
  [field: string]: unknown;
}

export type OutcomeStatus = 'unaffected' | 'restricted' | 'prohibited' | 'exempt' | 'benefited';

/** What the compiled law returns for one resident. Legal facts only, no economics. */
export interface Outcome {
  status: OutcomeStatus;
  flags: Record<string, boolean>;
  amounts: Record<string, number>;
  effects: { ruleId: string; text: string }[];
  error?: string;
}

/** Derived by the scenario's fixed, stated cost model (never by a language model). */
export interface Impact {
  moneyINR: number; // negative = worse off; unit is the scenario's moneyUnit
  commuteDeltaMin: number;
  emissions: number; // relative polluting activity still happening, 0..1 of this resident's baseline weight
  emissionsWeight: number;
  pain: number; // 0..1, drives ward height
}

export interface CompiledRule { id: string; versions: string[]; clause: string; quote: string; plain: string; quoteVerified?: boolean }

export interface GoldenCase {
  id: string;
  label: string;
  version: string; // policy version id this expectation is about
  ctx: Record<string, string | number>;
  persona: Record<string, unknown>;
  expect: { status?: OutcomeStatus[]; flags?: Record<string, boolean>; amounts?: Record<string, number> };
  why: string;
}
export interface GoldenResult { id: string; label: string; why: string; expected: GoldenCase['expect']; got: { status: string; flags: Record<string, boolean>; amounts: Record<string, number> }; pass: boolean }

export interface Compiled {
  key: string;
  scenarioId: string;
  versionId: string;
  model: string;
  title: string;
  summary: string;
  rules: CompiledRule[];
  code: string;
  /** outcomes[ctxKey][personaId] for every combination of the scenario's controls */
  outcomes: Record<string, Record<string, Outcome>>;
  golden?: { passed: number; total: number; results: GoldenResult[] };
  /** Compact outcomes for the scenario's crowd, per ctx key: one status letter per resident (u r p e b), one 0/1 per flag, one number per amount. */
  crowd?: Record<string, CrowdOutcomes>;
  stats: { ms: number; inputTokens: number; outputTokens: number; quotesVerified: number; quotesTotal: number; runtimeErrors: number; parseError?: string };
  cached?: boolean;
}

export interface CrowdOutcomes { status: string; flags: Record<string, string>; amounts: Record<string, number[]> }

export interface Control { key: string; label: string; options: { value: string | number; label: string }[]; default: string | number }

export interface ScenarioInfo {
  id: string;
  title: string;
  blurb: string;
  provenance: string;
  place: string;
  geo: { file: string; idProp: string; nameProp: string; groupFile?: string; groupProp?: string };
  controls: Control[];
  versions: { id: string; label: string; words: number; text: string }[];
  personas: Persona[];
  flagLabels: Record<string, string>;
  amountLabels: Record<string, string>;
  hasGolden: boolean;
  smog: boolean;
  moneyUnit: string;
  /** Scenarios built from an uploaded document ship their population, since the browser has no local copy. */
  crowd?: Persona[];
  studio?: import('./studio-types').StudioMeta;
}

export interface Reaction {
  id: string;
  bubble: string; // 3-7 word thought, shown over the resident on the map
  stance: 'support' | 'oppose' | 'mixed';
  quote: string;
  willComply: boolean;
  workaround: string | null;
  workaroundType: 'none' | 'compliance' | 'substitution' | 'evasion' | 'protest';
}

export interface Loophole { title: string; mechanism: string; personaIds: string[]; clauseGap: string; severity: 'low' | 'medium' | 'high'; patch: string }

export interface SwarmSynthesis {
  headline: string;
  loopholes: Loophole[];
  amendmentText: string;
  townhall: { group: string; lines: { personaId: string; text: string }[] };
}

export interface SwarmResult {
  key: string;
  reactions: Record<string, Reaction>;
  synthesis: SwarmSynthesis;
  stats: { ms: number; workers: number; workerModel: string; leadModel: string; tokens: number };
  cached?: boolean;
}

export type SwarmEvent =
  | { type: 'plan'; groups: { group: string; personaIds: string[] }[]; workerModel: string; leadModel: string; cached?: boolean }
  | { type: 'worker_start'; group: string }
  | { type: 'reactions'; group: string; reactions: Reaction[] } // part of a worker's answers, as they arrive
  | { type: 'worker_done'; group: string; reactions: Reaction[]; ms: number }
  | { type: 'worker_error'; group: string; error: string }
  | { type: 'lead_start' }
  | { type: 'lead_delta'; text: string }
  | { type: 'done'; result: SwarmResult }
  | { type: 'error'; error: string };

export type CompileEvent =
  | { type: 'start'; model: string; saved?: boolean }
  | { type: 'delta'; text: string }
  | { type: 'done'; compiled: Record<string, Compiled> }
  | { type: 'error'; error: string };

export function ctxKey(controls: Control[], ctx: Record<string, string | number>): string {
  return controls.map((c) => `${c.key}=${ctx[c.key] ?? c.default}`).join('&') || 'default';
}
