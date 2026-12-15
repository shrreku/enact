import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Outcome, Persona, Reaction } from '../shared/types';
import type { OpinionEvent, OpinionModel, OpinionPrediction, OpinionStance, OpinionWorkaround } from '../shared/opinion-types';
import { scenarioById, type ScenarioDef } from '../shared/scenarios/index';
import { callText, LEAD } from './claude';
import { DATA, getCompiled, keyOf, makeEvaluator } from './compile';

const CACHE = path.join(DATA, 'cache');
fs.mkdirSync(CACHE, { recursive: true });

const PROMPT_VERSION = 'o1';

export const OPINION_SYSTEM = `You are an empirical policy-behavior modeler. You read interview reactions from a sample of residents to a rule change, identify which resident facts and before/after legal outcomes drive their stance, compliance, and workaround behavior, and express those patterns as a clean, deterministic JavaScript function \`predict(p, before, after)\`. Output only the two requested XML blocks and nothing else.`;

const DROPPED_FACT_KEYS = new Set(['id', 'name', 'lon', 'lat', 'locality']);
const VALID_STANCES = new Set<OpinionStance>(['support', 'mixed', 'oppose']);
const VALID_WORKAROUNDS = new Set<OpinionWorkaround>(['none', 'compliance', 'substitution', 'evasion', 'protest']);
const FALLBACK_PREDICTION: OpinionPrediction = { stance: 'mixed', willComply: true, workaround: 'none' };

export interface SlimOutcome {
  status: Outcome['status'];
  flags: Record<string, boolean>;
  amounts: Record<string, number>;
}

interface LabeledRow {
  persona: Persona;
  before: Outcome;
  after: Outcome;
  reaction: Reaction;
}

function slimOutcome(o?: Outcome): SlimOutcome {
  return {
    status: o?.status ?? 'unaffected',
    flags: o?.flags ?? {},
    amounts: o?.amounts ?? {},
  };
}

/** Deterministic ~30% holdout split based solely on sha1(personaId)[0]. */
export function isHeldOut(personaId: string): boolean {
  const firstByte = crypto.createHash('sha1').update(personaId).digest()[0];
  return firstByte < 77; // 77 / 256 ≈ 30.08%
}

function outcomeChanged(a: Outcome, b: Outcome): boolean {
  if (a.status !== b.status) return true;
  const aFlags = a.flags ?? {};
  const bFlags = b.flags ?? {};
  for (const k of new Set([...Object.keys(aFlags), ...Object.keys(bFlags)])) {
    if (Boolean(aFlags[k]) !== Boolean(bFlags[k])) return true;
  }
  const aAmts = a.amounts ?? {};
  const bAmts = b.amounts ?? {};
  for (const k of new Set([...Object.keys(aAmts), ...Object.keys(bAmts)])) {
    if ((Number(aAmts[k]) || 0) !== (Number(bAmts[k]) || 0)) return true;
  }
  return false;
}

function summarizeOutcome(o: Outcome): string {
  const parts: string[] = [o.status];
  const trueFlags = Object.keys(o.flags ?? {}).filter((k) => Boolean(o.flags[k]));
  if (trueFlags.length) parts.push(`flags=[${trueFlags.join(',')}]`);
  const amts = Object.entries(o.amounts ?? {});
  if (amts.length) parts.push(`amounts={${amts.map(([k, v]) => `${k}:${v}`).join(',')}}`);
  return parts.join(' ');
}

function stripIdentity(p: Persona): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (!DROPPED_FACT_KEYS.has(k)) out[k] = v;
  }
  return out;
}

function formatOutcomeLabels(s: ScenarioDef): string {
  const flagEntries = Object.entries(s.flagLabels);
  const amountEntries = Object.entries(s.amountLabels);
  const flagBlock = flagEntries.length
    ? flagEntries.map(([k, v]) => `  - ${k}: ${v}`).join('\n')
    : '  (none)';
  const amountBlock = amountEntries.length
    ? amountEntries.map(([k, v]) => `  - ${k}: ${v}`).join('\n')
    : '  (none)';
  return `Outcome field labels:\nFlags:\n${flagBlock}\nAmounts:\n${amountBlock}`;
}

export function buildOpinionPrompt(s: ScenarioDef, trainRows: LabeledRow[]): { system: string; user: string } {
  const rowLines = trainRows.map((row) => {
    const facts = JSON.stringify(stripIdentity(row.persona));
    const beforeStr = summarizeOutcome(row.before);
    const afterStr = summarizeOutcome(row.after);
    const changed = outcomeChanged(row.before, row.after) ? 'yes' : 'no';
    const r = row.reaction;
    return `facts=${facts} | before=${beforeStr} -> after=${afterStr} | changed=${changed} | observed: stance=${r.stance} willComply=${r.willComply} workaroundType=${r.workaroundType}`;
  });

  const user = `Scenario: ${s.title} (${s.place})

Resident schema:
${s.schemaDoc}

${formatOutcomeLabels(s)}

Each line below is one interviewed resident from the TRAINING set (only true flags are listed; omitted flags are false):
${rowLines.join('\n')}

Write a JavaScript function \`predict(p, before, after)\` that predicts how any resident reacts to this policy change, based on their facts \`p\` and their before/after legal outcomes.
Your function will be scored on held-out interviewed residents that it has NOT seen, and then applied to the full resident population.

Inputs to \`predict(p, before, after)\`:
- \`p\`: resident object matching the schema above.
- \`before\`: \`{ status, flags, amounts }\` under the old rules.
- \`after\`: \`{ status, flags, amounts }\` under the new rules.

Return value of \`predict(p, before, after)\`:
\`{ stance: 'support' | 'mixed' | 'oppose', willComply: boolean, workaround: 'none' | 'compliance' | 'substitution' | 'evasion' | 'protest' }\`

Requirements:
- Plain ES2020 JavaScript only, no imports, no I/O, completely deterministic (no Math.random or Date).
- Must generalise from resident facts and before/after outcomes — never key on a resident's name, id, locality, or coordinates.
- Never throw on any valid resident; guard optional or nested fields safely.

Output exactly these two blocks and nothing else:
<rationale>
Three sentences explaining which resident facts and outcome changes drive stance, compliance, and workarounds.
</rationale>
<code>
function predict(p, before, after) { ... }
</code>`;

  return { system: OPINION_SYSTEM, user };
}

function block(text: string, tag: string): string | null {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].trim() : null;
}

/** Models occasionally XML-escape operators (`&&`, `<`, `>`) inside `<code>...</code>` blocks. */
function unescapeCode(code: string): string {
  return code
    .replace(/^```[a-z]*\n?/i, '')
    .replace(/```\s*$/, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

/** Runs model-written predict(p, before, after) inside a fresh V8 context with timeouts. */
export function makePredictor(code: string): {
  predict: (p: unknown, before: SlimOutcome, after: SlimOutcome) => OpinionPrediction;
  getErrors: () => number;
} {
  let errorCount = 0;
  let context: vm.Context | null = null;
  let run: vm.Script | null = null;

  try {
    const ctx = vm.createContext({});
    new vm.Script(`${code}\n;globalThis.__predict = predict;`).runInContext(ctx, { timeout: 1000 });
    if (typeof ctx.__predict !== 'function') throw new Error('predict is not a function');
    run = new vm.Script(`JSON.stringify(__predict(JSON.parse(__p), JSON.parse(__b), JSON.parse(__a)))`);
    context = ctx;
  } catch {
    context = null;
    run = null;
  }

  return {
    predict(p, before, after) {
      if (!context || !run) {
        errorCount++;
        return FALLBACK_PREDICTION;
      }
      try {
        context.__p = JSON.stringify(p);
        context.__b = JSON.stringify(before);
        context.__a = JSON.stringify(after);
        const raw = run.runInContext(context, { timeout: 200 }) as string;
        const o = JSON.parse(raw) as Record<string, unknown> | null;
        if (!o || typeof o !== 'object') {
          errorCount++;
          return FALLBACK_PREDICTION;
        }
        const stance = VALID_STANCES.has(o.stance as OpinionStance) ? (o.stance as OpinionStance) : null;
        if (!stance) {
          errorCount++;
          return FALLBACK_PREDICTION;
        }
        const willComply = typeof o.willComply === 'boolean' ? o.willComply : true;
        const workaround = VALID_WORKAROUNDS.has(o.workaround as OpinionWorkaround)
          ? (o.workaround as OpinionWorkaround)
          : 'none';
        return { stance, willComply, workaround };
      } catch {
        errorCount++;
        return FALLBACK_PREDICTION;
      }
    },
    getErrors: () => errorCount,
  };
}

const MOCK_RAW_RESPONSE = `<rationale>
Residents oppose the policy when a restriction directly stops their work, bars their vehicle, restricts their diesel generator, or leaves them prohibited under the new rules. Residents support the policy when the rules confer a direct benefit such as tax relief or work-from-home protection without imposing a ban on them. Residents who are unaffected or only face mild continuing restrictions such as hybrid schooling tend to hold a mixed stance and comply.
</rationale>
<code>
function predict(p, before, after) {
  var bf = (before && before.flags) || {};
  var af = (after && after.flags) || {};
  var ba = (before && before.amounts) || {};
  var aa = (after && after.amounts) || {};
  var aStatus = (after && after.status) || 'unaffected';

  if (typeof aa.annualTaxINR === 'number' || typeof ba.annualTaxINR === 'number') {
    var delta = (Number(aa.annualTaxINR) || 0) - (Number(ba.annualTaxINR) || 0);
    if (delta <= -1000 || (aStatus === 'benefited' && delta <= 0)) {
      return { stance: 'support', willComply: true, workaround: 'none' };
    }
    if (delta >= 1000) {
      return { stance: 'oppose', willComply: true, workaround: 'substitution' };
    }
    return { stance: 'mixed', willComply: true, workaround: 'none' };
  }

  var veh = (p && p.vehicle) || {};
  var newlyBanned = Boolean(af.vehicleBanned) && !Boolean(bf.vehicleBanned);
  var newlyStopped = Boolean(af.workStopped) && !Boolean(bf.workStopped);

  if (aStatus === 'benefited' && !af.vehicleBanned && !af.workStopped && !af.dgSetRestricted) {
    return { stance: 'support', willComply: true, workaround: 'none' };
  }

  if (Boolean(af.workStopped) || Boolean(af.vehicleBanned) || Boolean(af.dgSetRestricted) || aStatus === 'prohibited') {
    var wontComply = Boolean(p && p.dailyWage && newlyStopped) || Boolean(veh.commercial && newlyBanned);
    var workaround = af.vehicleBanned
      ? (veh.commercial ? (wontComply ? 'evasion' : 'substitution') : 'substitution')
      : (af.workStopped ? 'substitution' : 'compliance');
    return { stance: 'oppose', willComply: !wontComply, workaround: workaround };
  }

  var minorWorkaround = af.schoolHybrid ? 'compliance' : 'none';
  return { stance: 'mixed', willComply: true, workaround: minorWorkaround };
}
</code>`;

function stanceLetter(s: OpinionStance): string {
  if (s === 'support') return 's';
  if (s === 'oppose') return 'o';
  return 'm';
}

function workaroundLetter(w: OpinionWorkaround): string {
  if (w === 'compliance') return 'c';
  if (w === 'substitution') return 's';
  if (w === 'evasion') return 'e';
  if (w === 'protest') return 'p';
  return 'n';
}

function majorityStance(rows: LabeledRow[]): OpinionStance {
  const counts: Record<OpinionStance, number> = { support: 0, mixed: 0, oppose: 0 };
  for (const row of rows) counts[row.reaction.stance]++;
  let best: OpinionStance = 'mixed';
  let bestCount = -1;
  for (const s of ['mixed', 'oppose', 'support'] as OpinionStance[]) {
    if (counts[s] > bestCount) {
      best = s;
      bestCount = counts[s];
    }
  }
  return best;
}

type SavedOpinion = {
  raw: string;
  stats: { ms: number; inputTokens: number; outputTokens: number };
  model: string;
  scenarioId: string;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleOpinion(body: any, emit: (e: OpinionEvent) => void): Promise<void> {
  const scenarioId = typeof body?.scenarioId === 'string' ? body.scenarioId : '';
  const aKey = typeof body?.aKey === 'string' ? body.aKey : '';
  const bKey = typeof body?.bKey === 'string' ? body.bKey : '';
  const rawCtx: Record<string, string | number> =
    body?.ctx && typeof body.ctx === 'object' ? (body.ctx as Record<string, string | number>) : {};
  const reactions: Record<string, Reaction> =
    body?.reactions && typeof body.reactions === 'object' ? (body.reactions as Record<string, Reaction>) : {};
  const fresh = Boolean(body?.fresh);
  const useMock = Boolean(body?.mock) || process.env.OPINION_MOCK === '1';

  const scenario = scenarioById(scenarioId);
  const a = getCompiled(aKey);
  const b = getCompiled(bKey);
  if (!scenario || !a || !b) {
    emit({ type: 'error', error: 'compile first' });
    return;
  }

  const ctx: Record<string, string | number> = { ...rawCtx };
  for (const c of scenario.controls) {
    if (ctx[c.key] === undefined) ctx[c.key] = c.default;
  }
  const cKey = keyOf(scenario.controls, ctx);
  const defaultOutcome: Outcome = { status: 'unaffected', flags: {}, amounts: {}, effects: [] };

  const trainRows: LabeledRow[] = [];
  const testRows: LabeledRow[] = [];
  for (const p of scenario.personas) {
    const r = reactions[p.id];
    if (!r || !VALID_STANCES.has(r.stance)) continue;
    const row: LabeledRow = {
      persona: p,
      before: a.outcomes[cKey]?.[p.id] ?? defaultOutcome,
      after: b.outcomes[cKey]?.[p.id] ?? defaultOutcome,
      reaction: r,
    };
    if (isHeldOut(p.id)) testRows.push(row);
    else trainRows.push(row);
  }

  if (trainRows.length === 0) {
    emit({ type: 'error', error: 'no reactions provided' });
    return;
  }

  const model = useMock ? 'mock' : LEAD;
  emit({ type: 'start', model, train: trainRows.length, test: testRows.length });

  const { system, user } = buildOpinionPrompt(scenario, trainRows);
  const key = crypto
    .createHash('sha1')
    .update([PROMPT_VERSION, model, system, user].join('\u0000'))
    .digest('hex')
    .slice(0, 16);
  const cacheFile = path.join(CACHE, `opinion-${key}.json`);

  let raw = '';
  let stats = { ms: 0, inputTokens: 0, outputTokens: 0 };
  let cached = false;
  const t0 = Date.now();

  let actualModel = model;
  if (useMock) {
    raw = MOCK_RAW_RESPONSE;
    emit({ type: 'delta', text: raw });
  } else if (!fresh && fs.existsSync(cacheFile)) {
    const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as SavedOpinion;
    raw = saved.raw;
    stats = saved.stats;
    actualModel = saved.model || model;
    cached = true;
    const replayCode = unescapeCode(block(raw, 'code') ?? raw);
    const step = Math.max(1, Math.ceil(replayCode.length / 26));
    for (let i = 0; i < replayCode.length; i += step) {
      emit({ type: 'delta', text: replayCode.slice(i, i + step) });
      await new Promise((r) => setTimeout(r, 45));
    }
  } else {
    const r = await callText({
      model: LEAD,
      system,
      user,
      effort: 'low',
      maxTokens: 6000,
      onDelta: (text) => emit({ type: 'delta', text }),
    });
    raw = r.text;
    actualModel = r.model;
    stats = { ms: Date.now() - t0, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
    if (!fs.existsSync(cacheFile) || r.model === LEAD) {
      const toSave: SavedOpinion = { raw, stats, model: r.model, scenarioId: scenario.id };
      fs.writeFileSync(cacheFile, JSON.stringify(toSave, null, 1));
    }
  }

  const rationale = block(raw, 'rationale') ?? '';
  const code = unescapeCode(block(raw, 'code') ?? '');

  const predictor = makePredictor(code);
  const named: OpinionModel['named'] = {};

  let trainStanceCorrect = 0;
  for (const row of trainRows) {
    const pred = predictor.predict(row.persona, slimOutcome(row.before), slimOutcome(row.after));
    if (pred.stance === row.reaction.stance) trainStanceCorrect++;
    named[row.persona.id] = { predicted: pred.stance, actual: row.reaction.stance, heldOut: false };
  }

  const baseStance = majorityStance(trainRows);
  let baselineCorrect = 0;
  let testStanceCorrect = 0;
  let testComplyCorrect = 0;
  for (const row of testRows) {
    const pred = predictor.predict(row.persona, slimOutcome(row.before), slimOutcome(row.after));
    if (pred.stance === row.reaction.stance) testStanceCorrect++;
    if (pred.willComply === row.reaction.willComply) testComplyCorrect++;
    if (row.reaction.stance === baseStance) baselineCorrect++;
    named[row.persona.id] = { predicted: pred.stance, actual: row.reaction.stance, heldOut: true };
  }

  // Batch-execute evaluate(A), evaluate(B), and predict() inside one V8 sandbox call over the entire crowd.
  const batchCtx = vm.createContext({});
  new vm.Script(`${b.code}\n;globalThis.__evalB = evaluate;`).runInContext(batchCtx, { timeout: 1000 });
  if (a.code === b.code) {
    new vm.Script(`globalThis.__evalA = __evalB;`).runInContext(batchCtx, { timeout: 500 });
  } else {
    new vm.Script(`${a.code}\n;globalThis.__evalA = evaluate;`).runInContext(batchCtx, { timeout: 1000 });
  }
  let predLoaded = true;
  try {
    new vm.Script(`${code}\n;globalThis.__predict = predict;`).runInContext(batchCtx, { timeout: 1000 });
  } catch {
    predLoaded = false;
  }
  batchCtx.__crowdJson = JSON.stringify(scenario.crowd);
  batchCtx.__ctxJson = JSON.stringify(ctx);
  batchCtx.__vA = a.versionId;
  batchCtx.__vB = b.versionId;
  batchCtx.__ok = predLoaded;
  new vm.Script(`globalThis.__crowd = JSON.parse(__crowdJson); globalThis.__ctx = JSON.parse(__ctxJson); delete globalThis.__crowdJson; delete globalThis.__ctxJson;`).runInContext(batchCtx, { timeout: 5000 });

  const batchScript = new vm.Script(`(() => {
    const cr = __crowd, c = __ctx, vA = __vA, vB = __vB, ok = __ok;
    const n = cr.length;
    const st = new Array(n), cp = new Array(n), wk = new Array(n);
    const counts = { support: 0, mixed: 0, oppose: 0, wontComply: 0 };
    let errs = 0;
    const slim = (o) => ({ status: (o && o.status) || 'unaffected', flags: (o && o.flags) || {}, amounts: (o && o.amounts) || {} });
    const wChar = (w) => w === 'compliance' ? 'c' : w === 'substitution' ? 's' : w === 'evasion' ? 'e' : w === 'protest' ? 'p' : 'n';
    for (let i = 0; i < n; i++) {
      let pred = { stance: 'mixed', willComply: true, workaround: 'none' };
      if (!ok) { errs++; }
      else {
        try {
          const bf = __evalA(cr[i], c, vA);
          const af = __evalB(cr[i], c, vB);
          const o = __predict(cr[i], slim(bf), slim(af));
          if (o && (o.stance === 'support' || o.stance === 'mixed' || o.stance === 'oppose')) {
            pred = { stance: o.stance, willComply: typeof o.willComply === 'boolean' ? o.willComply : true, workaround: typeof o.workaround === 'string' ? o.workaround : 'none' };
          } else { errs++; }
        } catch { errs++; }
      }
      st[i] = pred.stance === 'support' ? 's' : pred.stance === 'oppose' ? 'o' : 'm';
      cp[i] = pred.willComply ? '1' : '0';
      wk[i] = wChar(pred.workaround);
      counts[pred.stance]++;
      if (!pred.willComply) counts.wontComply++;
    }
    return JSON.stringify({ stance: st.join(''), comply: cp.join(''), workaround: wk.join(''), counts, errs });
  })()`);

  const execT0 = performance.now();
  const batchRes = JSON.parse(batchScript.runInContext(batchCtx, { timeout: 10000 }) as string) as {
    stance: string;
    comply: string;
    workaround: string;
    counts: { support: number; mixed: number; oppose: number; wontComply: number };
    errs: number;
  };
  const execMs = Math.max(1, Math.round(performance.now() - execT0));

  const elapsedMs = useMock ? Date.now() - t0 : stats.ms;
  const result: OpinionModel = {
    key,
    model: actualModel,
    code,
    rationale,
    train: { n: trainRows.length, stanceCorrect: trainStanceCorrect },
    test: { n: testRows.length, stanceCorrect: testStanceCorrect, complyCorrect: testComplyCorrect },
    baseline: { stance: baseStance, correct: baselineCorrect },
    named,
    crowd: {
      stance: batchRes.stance,
      comply: batchRes.comply,
      workaround: batchRes.workaround,
      counts: batchRes.counts,
    },
    execMs,
    runtimeErrors: predictor.getErrors() + batchRes.errs,
    ms: elapsedMs,
    inputTokens: stats.inputTokens,
    outputTokens: stats.outputTokens,
    ...(cached ? { cached: true } : {}),
    ...(useMock ? { mock: true } : {}),
  };

  emit({ type: 'done', model: result });
}
