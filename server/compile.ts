import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Compiled, CompiledRule, Control, GoldenResult, Outcome } from '../shared/types';
import type { ScenarioDef } from '../shared/scenarios/index';
import { callText, LEAD } from './claude';
import { runSandboxed } from './sandbox';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA = path.join(here, '..', 'data');
const CACHE = path.join(DATA, 'cache');
fs.mkdirSync(CACHE, { recursive: true });

const PROMPT_VERSION = 'j1';

export function versionText(s: ScenarioDef, versionId: string): string {
  const v = s.versionFiles.find((x) => x.id === versionId);
  if (!v) throw new Error(`unknown version ${versionId}`);
  const raw = fs.readFileSync(path.join(DATA, 'policies', v.file), 'utf8');
  const i = raw.indexOf('\n---\n'); // files start with a provenance header, then the verbatim document
  return (i >= 0 && i < 3000 ? raw.slice(i + 5) : raw).trim();
}

const SYSTEM = `You are a legal-rules compiler. You read successive versions of an official policy document and compile them into one executable JavaScript function that decides, for one resident and one version, what that version does to them. You output only the format requested. You encode what the text says, including its exceptions, provisos, notes, geographic scope and thresholds, and nothing it does not say.`;

export interface VersionText { id: string; text: string }

function userPrompt(s: ScenarioDef, versions: VersionText[]): string {
  const ids = versions.map((v) => `'${v.id}'`).join(' | ');
  return `${versions.map((v) => `<document version="${v.id}">\n${v.text}\n</document>`).join('\n\n')}

These are ${versions.length} versions of the same instrument. Compile them into a single function \`evaluate(p, ctx, version)\` where version is ${ids}.

Input resident:
${s.schemaDoc}

Context:
${s.ctxDoc}

Return value:
{
  status: 'unaffected' | 'restricted' | 'prohibited' | 'exempt' | 'benefited',
  //  prohibited = something this resident does is banned outright
  //  restricted = a provision changes how they must work, study, travel or pay, without banning them outright
  //  exempt = a ban would have caught them but a specific exception in the text saves them
  //  benefited = the document confers a concrete benefit on them; unaffected otherwise
  flags: { ... }, amounts: { ... },
  effects: [{ ruleId: string, text: string }]  // one entry per rule that fires for this resident, text = one plain sentence about this resident
}
${s.outcomeDoc}

Rules for the compilation:
- Cover every provision that can change the outcome for some resident describable by the schema. Skip provisions that only instruct agencies and touch no resident field.
- Apply exactly the scope each version's text gives: which class of thing, which threshold, which place, which exception. Do not extend a provision to cases the text does not name, and do not carry over an exception a version does not state.
- A difference in outcome between versions must come from a difference between their texts. Where a provision is materially the same in several versions, encode it once and apply it identically. Where one version spells out something another only incorporates by reference, treat them alike and say so in that rule's "plain" text.
- Plain ES2020, no imports, no I/O, deterministic, never throws on a valid resident.

Output exactly these four blocks and nothing else:
<title>short title of the instrument and the versions compared</title>
<summary>two sentences: what the instrument does to residents, then what changes between the versions</summary>
<rules>
[{"id": "R1", "versions": ["A", "B"], "clause": "where it sits, e.g. Stage III, clause 4", "quote": "verbatim contiguous excerpt from one of the listed versions, at most 240 characters, copied character for character", "plain": "one-sentence plain-English rule"}]
</rules>
<code>
function evaluate(p, ctx, version) { ... }
</code>
"versions" lists every version in which the rule applies; a rule whose scope differs between versions is two rules. Every ruleId used in the code must appear in <rules>. <rules> must be valid JSON.`;
}

// Quotes are matched on letters and digits only, so spacing, punctuation and markdown never cause a miss.
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '');

function block(text: string, tag: string): string | null {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].trim() : null;
}

export function combos(controls: Control[]): Record<string, string | number>[] {
  let out: Record<string, string | number>[] = [{}];
  for (const c of controls) out = out.flatMap((o) => c.options.map((opt) => ({ ...o, [c.key]: opt.value })));
  return out;
}
export const keyOf = (controls: Control[], ctx: Record<string, string | number>) => controls.map((c) => `${c.key}=${ctx[c.key] ?? c.default}`).join('&') || 'default';

/**
 * Everything a compiled program is run on, in one sandbox call: the named residents and test cases (full outcomes)
 * and the whole crowd (packed into strings) for every version and setting.
 */
const BUILD_DRIVER = `(a, fns) => {
  const evaluate = fns[0];
  if (typeof evaluate !== 'function') throw new Error('evaluate is not a function');
  const full = (p, c, v) => {
    try {
      const o = JSON.parse(JSON.stringify(evaluate(JSON.parse(JSON.stringify(p)), JSON.parse(JSON.stringify(c)), v)));
      return { status: o.status ?? 'unaffected', flags: o.flags ?? {}, amounts: o.amounts ?? {}, effects: Array.isArray(o.effects) ? o.effects : [] };
    } catch (e) {
      return { status: 'unaffected', flags: {}, amounts: {}, effects: [], error: String((e && e.message) || e).slice(0, 200) };
    }
  };
  const packed = (c, v) => {
    const n = a.crowd.length, fks = a.flagKeys, aks = a.amountKeys;
    const st = new Array(n), fl = {}, am = {};
    for (const k of fks) fl[k] = new Array(n);
    for (const k of aks) am[k] = new Array(n);
    let errs = 0;
    for (let i = 0; i < n; i++) {
      let o;
      try { o = evaluate(a.crowd[i], c, v) || {}; } catch { errs++; o = {}; }
      st[i] = (o.status || 'u')[0];
      const ofl = o.flags || {}, oam = o.amounts || {};
      for (const k of fks) fl[k][i] = ofl[k] ? '1' : '0';
      for (const k of aks) am[k][i] = Math.round(Number(oam[k]) || 0);
    }
    const flags = {};
    for (const k of fks) flags[k] = fl[k].join('');
    return { status: st.join(''), flags, amounts: am, runtimeErrors: errs };
  };
  const out = {};
  for (const v of a.versions) {
    const outcomes = {}, crowd = {};
    for (const x of a.combos) {
      outcomes[x.key] = {};
      for (const p of a.personas) outcomes[x.key][p.id] = full(p, x.ctx, v);
      crowd[x.key] = packed(x.ctx, v);
    }
    const golden = a.golden.filter((g) => g.version === v).map((g) => full(Object.assign({ id: g.id }, g.persona), g.ctx, v));
    out[v] = { outcomes, crowd, golden };
  }
  return out;
}`;

type Packed = { status: string; flags: Record<string, string>; amounts: Record<string, number[]>; runtimeErrors: number };
type BuildRun = Record<string, { outcomes: Record<string, Record<string, Outcome>>; crowd: Record<string, Packed>; golden: Outcome[] }>;

type Stats = { ms: number; inputTokens: number; outputTokens: number };

async function build(s: ScenarioDef, raw: string, versions: VersionText[], setKey: string, model: string, stats: Stats): Promise<Record<string, Compiled>> {
  let rules: CompiledRule[] = [];
  let parseError: string | undefined;
  try { rules = JSON.parse(block(raw, 'rules') ?? '[]'); } catch (e) { parseError = `rules JSON: ${(e as Error).message}`; }
  let code = block(raw, 'code') ?? '';
  code = code
    .replace(/^```[a-z]*\n?/i, '')
    .replace(/```\s*$/, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
  if (!code) parseError = (parseError ? parseError + '; ' : '') + 'no <code> block';

  const docs = Object.fromEntries(versions.map((v) => [v.id, norm(v.text)]));
  for (const r of rules) {
    if (!Array.isArray(r.versions) || !r.versions.length) r.versions = versions.map((v) => v.id);
    const q = norm(r.quote ?? '');
    r.quoteVerified = q.length > 12 && r.versions.some((v) => docs[v]?.includes(q));
  }

  const flagKeys = Object.keys(s.flagLabels);
  const amountKeys = Object.keys(s.amountLabels);
  const ctxs = combos(s.controls).map((ctx) => ({ key: keyOf(s.controls, ctx), ctx }));
  let ran: BuildRun | null = null;
  if (code) {
    try {
      ran = await runSandboxed<BuildRun>([{ code, name: 'evaluate' }], BUILD_DRIVER, {
        versions: versions.map((v) => v.id), combos: ctxs, personas: s.personas, crowd: s.crowd, golden: s.golden, flagKeys, amountKeys,
      }, 60000);
    } catch (e) {
      parseError = (parseError ? parseError + '; ' : '') + `code did not load: ${(e as Error).message}`;
    }
  }
  const failed: Outcome = { status: 'unaffected', flags: {}, amounts: {}, effects: [], error: 'code did not load' };

  const out: Record<string, Compiled> = {};
  for (const v of versions) {
    const mine = rules.filter((r) => r.versions.includes(v.id));
    const got = ran?.[v.id];
    const outcomes: Compiled['outcomes'] = {};
    let runtimeErrors = 0;
    const crowd: NonNullable<Compiled['crowd']> = {};
    for (const { key: k } of ctxs) {
      outcomes[k] = {};
      for (const p of s.personas) {
        const o = got?.outcomes[k]?.[p.id] ?? failed;
        if (o.error) runtimeErrors++;
        outcomes[k][p.id] = o;
      }
      const res = got?.crowd[k];
      if (res) {
        runtimeErrors += res.runtimeErrors;
        crowd[k] = { status: res.status, flags: res.flags, amounts: res.amounts };
      } else {
        const zeros = '0'.repeat(s.crowd.length);
        crowd[k] = {
          status: 'u'.repeat(s.crowd.length),
          flags: Object.fromEntries(flagKeys.map((f) => [f, zeros])),
          amounts: Object.fromEntries(amountKeys.map((f) => [f, new Array<number>(s.crowd.length).fill(0)])),
        };
      }
    }
    let golden: Compiled['golden'];
    const cases = s.golden.filter((g) => g.version === v.id);
    if (cases.length) {
      const results: GoldenResult[] = cases.map((g, gi) => {
        const o: Outcome = got?.golden[gi] ?? failed;
        let pass = !o.error;
        if (g.expect.status && !g.expect.status.includes(o.status)) pass = false;
        for (const [f, want] of Object.entries(g.expect.flags ?? {})) if (!!o.flags[f] !== want) pass = false;
        for (const [f, want] of Object.entries(g.expect.amounts ?? {})) if (!(Math.abs(Number(o.amounts[f]) - want) <= Math.max(50, want * 0.01))) pass = false;
        return { id: g.id, label: g.label, why: g.why, expected: g.expect, got: { status: o.error ? 'error' : o.status, flags: o.flags, amounts: o.amounts }, pass };
      });
      golden = { passed: results.filter((r) => r.pass).length, total: results.length, results };
    }
    out[v.id] = {
      key: `${setKey}:${v.id}`, scenarioId: s.id, versionId: v.id, model,
      title: block(raw, 'title') ?? v.id, summary: block(raw, 'summary') ?? '', rules: mine, code, outcomes, golden, crowd,
      stats: { ...stats, quotesVerified: mine.filter((r) => r.quoteVerified).length, quotesTotal: mine.length, runtimeErrors, parseError },
    };
    mem.set(out[v.id].key, out[v.id]);
  }
  return out;
}

const mem = new Map<string, Compiled>();
export const getCompiled = (key: string) => mem.get(key);

export type Effort = 'low' | 'medium' | 'high';
export const DEFAULT_EFFORT: Effort = (process.env.COMPILE_EFFORT as Effort) ?? 'medium';
export interface CompileRequest { scenario: ScenarioDef; model?: string; extra?: VersionText[]; fresh?: boolean; effort?: Effort; onDelta?: (t: string) => void }

function cacheKeyFor(s: ScenarioDef, model: string, effort: Effort, extra?: VersionText[]): string {
  const versions: VersionText[] = [...s.versionFiles.map((v) => ({ id: v.id, text: versionText(s, v.id) })), ...(extra ?? [])];
  const prompt = userPrompt(s, versions);
  return crypto.createHash('sha1').update([PROMPT_VERSION, model, effort, s.id, SYSTEM, prompt].join('\u0000')).digest('hex').slice(0, 16);
}

/** True when a compiled program for this scenario + model already sits in data/cache. */
export function hasCachedCompile(s: ScenarioDef, model: string, effort: Effort = DEFAULT_EFFORT, extra?: VersionText[]): boolean {
  return fs.existsSync(path.join(CACHE, `compile-${cacheKeyFor(s, model, effort, extra)}.json`));
}

/** The model that actually wrote a saved program (a live fallback may have run on another model than the one asked for). */
export function cachedCompileModel(s: ScenarioDef, model: string, effort: Effort = DEFAULT_EFFORT, extra?: VersionText[]): string | null {
  const file = path.join(CACHE, `compile-${cacheKeyFor(s, model, effort, extra)}.json`);
  if (!fs.existsSync(file)) return null;
  try { return (JSON.parse(fs.readFileSync(file, 'utf8')) as { model?: string }).model ?? model; } catch { return model; }
}

/** One model call compiles every version together, so differences in outcome trace to differences in text. */
export async function compile(req: CompileRequest): Promise<Record<string, Compiled>> {
  const s = req.scenario;
  const model = req.model ?? LEAD;
  const effort = req.effort ?? DEFAULT_EFFORT;
  const versions: VersionText[] = [...s.versionFiles.map((v) => ({ id: v.id, text: versionText(s, v.id) })), ...(req.extra ?? [])];
  const prompt = userPrompt(s, versions);
  const setKey = crypto.createHash('sha1').update([PROMPT_VERSION, model, effort, s.id, SYSTEM, prompt].join('\u0000')).digest('hex').slice(0, 16);
  const file = path.join(CACHE, `compile-${setKey}.json`);

  if (!req.fresh && fs.existsSync(file)) {
    // Replay the saved model output through today's sandbox, residents and test cases.
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { raw: string; stats: Stats; model?: string };
    const out = await build(s, saved.raw, versions, setKey, saved.model ?? model, saved.stats);
    for (const c of Object.values(out)) c.cached = true;
    return out;
  }

  const t0 = Date.now();
  const r = await callText({ model, system: SYSTEM, user: prompt, maxTokens: 32000, effort, fast: true, onDelta: req.onDelta });
  const stats = { ms: Date.now() - t0, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  // Save new runs to cache, without overwriting an existing Claude cache file when live fallback ran on another model.
  if (!fs.existsSync(file) || r.model === model) {
    fs.writeFileSync(file, JSON.stringify({ raw: r.text, stats, model: r.model, effort, scenarioId: s.id, versions: versions.map((v) => v.id) }, null, 1));
  }
  return await build(s, r.text, versions, setKey, r.model, stats);
}
