import type { Persona } from './types';

/** Which amount fixed by the law's own text counts as rupees gained (+1) or paid (-1) by the resident. */
export interface StudioMoney { amount: string; sign: 1 | -1; per: string }

/** What the lead model designed for a document nobody prepared in advance. */
export interface StudioMeta {
  place: 'delhi' | 'india';
  money: StudioMoney | null;
  /** The population generator the model wrote: makeResident(r, place). */
  generatorCode: string;
  schemaDoc: string;
  model: string;
  /** True when the "before" version is "no instrument in force". */
  singleDocument: boolean;
  createdAt: string;
}

export interface StudioRequest { place: 'delhi' | 'india'; before?: string; after: string; title?: string; fresh?: boolean }

export type StudioEvent =
  | { type: 'stage'; stage: 'design' | 'population' | 'compile'; model?: string; note?: string }
  | { type: 'delta'; text: string; stage: 'design' | 'compile'; replay?: boolean }
  | { type: 'population'; named: number; crowd: number; fields: string[]; sample: Persona[]; generatorErrors: number }
  | { type: 'done'; scenarioId: string; title: string }
  | { type: 'error'; error: string };

export interface CrossCheckVersion { version: string; n: number; statusAgree: number; fullAgree: number }
export interface CrossCheckResult {
  lead: string; other: string; otherMs: number; cached: boolean;
  versions: CrossCheckVersion[];
  /** Named residents the two independent programs decide differently. */
  disagreements: { personaId: string; name: string; version: string; lead: string; other: string }[];
}
export type CrossCheckEvent = { type: 'start'; model: string } | { type: 'delta'; text: string } | { type: 'done'; result: CrossCheckResult } | { type: 'error'; error: string };
