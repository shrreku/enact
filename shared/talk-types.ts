export interface PollAnswer { id: string; answer: 'yes' | 'no' | 'unsure'; reason: string }
export interface PollResult { scenarioId: string; ctxKey: string; question: string; answers: Record<string, PollAnswer>; model: string; ms: number; cached?: boolean }

export type AskEvent =
  | { type: 'start'; model: string; cached: boolean }
  | { type: 'delta'; text: string }
  | { type: 'done'; answer: string; model: string; cached: boolean }
  | { type: 'error'; error: string };

export type PollEvent =
  | { type: 'plan'; question: string; groups: { group: string; personaIds: string[] }[]; model: string; cached: boolean }
  | { type: 'group_start'; group: string }
  | { type: 'group_done'; group: string; answers: PollAnswer[]; ms: number }
  | { type: 'group_error'; group: string; error: string }
  | { type: 'done'; result: PollResult }
  | { type: 'error'; error: string };

export interface GroupLine { id: string; text: string }
export type GroupEvent =
  | { type: 'start'; model: string; cached: boolean }
  | { type: 'line'; line: GroupLine }
  | { type: 'done'; lines: GroupLine[]; model: string; cached: boolean }
  | { type: 'error'; error: string };
