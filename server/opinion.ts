import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Outcome, Persona, Reaction } from '../shared/types';
import type { OpinionEvent, OpinionModel, OpinionPrediction, OpinionStance, OpinionWorkaround } from '../shared/opinion-types';
import { scenarioById, type ScenarioDef } from '../shared/scenarios/index';
import { callText, LEAD } from './claude';
import { DATA, getCompiled, keyOf } from './compile';
import { runSandboxed } from './sandbox';

const CACHE = path.join(DATA, 'cache');
fs.mkdirSync(CACHE, { recursive: true });

const PROMPT_VERSION = 'o1';

export const OPINION_SYSTEM = `You are an empirical policy-behavior modeler. You read interview reactions from a sample of residents to a rule change, identify which resident facts and before/after legal outcomes drive their stance, compliance, and workaround behavior, and express those patterns as a clean, deterministic JavaScript function \`predict(p, before, after)\`. Output only the two requested XML blocks and nothing else.`;

const DROPPED_FACT_KEYS = new Set(['id', 'name', 'lon', 'lat', 'locality']);
const VALID_STANCES = new Set<OpinionStance>(['support', 'mixed', 'oppose']);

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

/**
 * predict() on the interviewed residents (scored against what they said) and evaluate(A), evaluate(B), predict() on the
 * whole crowd, in one sandbox call. fns = [evaluate A, evaluate B or nothing, predict or nothing].
 */
const OPINION_DRIVER = `(a, fns) => {
  const evalA = fns[0], evalB = fns[1] || fns[0], predict = fns[2];
  const ok = typeof predict === 'function';
  const FALLBACK = { stance: 'mixed', willComply: true, workaround: 'none' };
  const STANCES = ['support', 'mixed', 'oppose'], WORK = ['none', 'compliance', 'substitution', 'evasion', 'protest'];
  let rowErrs = 0;
  const rows = a.rows.map((r) => {
    if (!ok) { rowErrs++; return FALLBACK; }
    try {
      const o = JSON.parse(JSON.stringify(predict(JSON.parse(JSON.stringify(r.p)), r.before, r.after)));
      if (!o || typeof o !== 'object' || STANCES.indexOf(o.stance) < 0) { rowErrs++; return FALLBACK; }
      return { stance: o.stance, willComply: typeof o.willComply === 'boolean' ? o.willComply : true, workaround: WORK.indexOf(o.workaround) >= 0 ? o.workaround : 'none' };
    } catch { rowErrs++; return FALLBACK; }
  });
  const cr = a.crowd, c = a.ctx, n = cr.length;
  const st = new Array(n), cp = new Array(n), wk = new Array(n);
  const counts = { support: 0, mixed: 0, oppose: 0, wontComply: 0 };
  let errs = 0;
  const slim = (o) => ({ status: (o && o.status) || 'unaffected', flags: (o && o.flags) || {}, amounts: (o && o.amounts) || {} });
  const wChar = (w) => w === 'compliance' ? 'c' : w === 'substitution' ? 's' : w === 'evasion' ? 'e' : w === 'protest' ? 'p' : 'n';
  const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    let pred = FALLBACK;
    if (!ok) { errs++; }
    else {
      try {
        const bf = evalA(cr[i], c, a.vA);
        const af = evalB(cr[i], c, a.vB);
        const o = predict(cr[i], slim(bf), slim(af));
        if (o && STANCES.indexOf(o.stance) >= 0) {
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
  return { rows, rowErrs, crowd: { stance: st.join(''), comply: cp.join(''), workaround: wk.join(''), counts }, errs, ms: Date.now() - t0 };
}`;

type OpinionRun = {
  rows: OpinionPrediction[];
  rowErrs: number;
  crowd: { stance: string; comply: string; workaround: string; counts: { support: number; mixed: number; oppose: number; wontComply: number } };
  errs: number;
  ms: number;
};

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

  const { system, user } = buildOpinionPrompt(scenario, trainRows);
  const key = crypto
    .createHash('sha1')
    .update([PROMPT_VERSION, model, system, user].join('\u0000'))
    .digest('hex')
    .slice(0, 16);
  const cacheFile = path.join(CACHE, `opinion-${key}.json`);
  emit({ type: 'start', model, train: trainRows.length, test: testRows.length, saved: !useMock && !fresh && fs.existsSync(cacheFile) });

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
    // A saved model is loaded whole; nothing is typed out again.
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

  const named: OpinionModel['named'] = {};
  const all = [...trainRows, ...testRows];
  const programs = [{ code: a.code, name: 'evaluate' }, a.code === b.code ? { code: '', name: 'evaluate' } : { code: b.code, name: 'evaluate' }];
  const args = { rows: all.map((r) => ({ p: r.persona, before: slimOutcome(r.before), after: slimOutcome(r.after) })), crowd: scenario.crowd, ctx, vA: a.versionId, vB: b.versionId };
  const execT0 = performance.now();
  let ran: OpinionRun;
  try {
    ran = await runSandboxed<OpinionRun>([...programs, { code, name: 'predict' }], OPINION_DRIVER, args);
  } catch {
    ran = await runSandboxed<OpinionRun>(programs, OPINION_DRIVER, args); // predict() did not load: everyone gets the fallback
  }
  const preds = ran.rows;

  let trainStanceCorrect = 0;
  trainRows.forEach((row, i) => {
    const pred = preds[i];
    if (pred.stance === row.reaction.stance) trainStanceCorrect++;
    named[row.persona.id] = { predicted: pred.stance, actual: row.reaction.stance, heldOut: false };
  });

  const baseStance = majorityStance(trainRows);
  let baselineCorrect = 0;
  let testStanceCorrect = 0;
  let testComplyCorrect = 0;
  testRows.forEach((row, i) => {
    const pred = preds[trainRows.length + i];
    if (pred.stance === row.reaction.stance) testStanceCorrect++;
    if (pred.willComply === row.reaction.willComply) testComplyCorrect++;
    if (row.reaction.stance === baseStance) baselineCorrect++;
    named[row.persona.id] = { predicted: pred.stance, actual: row.reaction.stance, heldOut: true };
  });

  const batchRes = { ...ran.crowd, errs: ran.errs };
  const execMs = Math.max(1, Math.round(ran.ms || performance.now() - execT0));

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
    runtimeErrors: ran.rowErrs + batchRes.errs,
    ms: elapsedMs,
    inputTokens: stats.inputTokens,
    outputTokens: stats.outputTokens,
    ...(cached ? { cached: true } : {}),
    ...(useMock ? { mock: true } : {}),
  };

  emit({ type: 'done', model: result });
}
