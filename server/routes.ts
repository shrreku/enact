// What the API does, independent of how it is served: server/main.ts puts these behind Express, and the static site
// (web/src/local) runs them in the visitor's browser.
import fs from 'node:fs';
import path from 'node:path';
import type { ScenarioInfo } from '../shared/types';
import { SCENARIOS, scenarioById } from '../shared/scenarios/index';
import { compile, getCompiled, hasCachedCompile, cachedCompileModel, versionText, DATA } from './compile';
import { runSwarm } from './swarm';
import { LEAD, LIVE_MODEL, BASELINES, USE_OPENAI_LIVE, WORKER, liveDisabled } from './claude';
import { handleRun } from './run';
import { handleOpinion } from './opinion';
import { handleStudio, handleCrossCheck } from './studio';
import { handleAsk, handleGroup, handlePoll, savedTalk } from './talk';
import { amendedText } from '../shared/amend';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Emit = (e: any) => void;

export function scenarios() {
  const out: ScenarioInfo[] = [];
  for (const s of SCENARIOS) {
    try {
      out.push({
        id: s.id, title: s.title, blurb: s.blurb, provenance: s.provenance, place: s.place, geo: s.geo, controls: s.controls,
        versions: s.versionFiles.map((v) => { const text = versionText(s, v.id); return { id: v.id, label: v.label, text, words: text.split(/\s+/).length }; }),
        personas: s.personas, flagLabels: s.flagLabels, amountLabels: s.amountLabels, hasGolden: s.golden.length > 0, smog: s.smog, moneyUnit: s.moneyUnit,
        ...(s.dynamic ? { crowd: s.crowd, studio: s.studio } : {}),
      });
    } catch (e) { console.warn(`scenario ${s.id} unavailable:`, (e as Error).message); }
  }
  return { scenarios: out, models: { lead: LEAD, worker: WORKER, live: LIVE_MODEL, baselines: BASELINES }, noLive: !!liveDisabled() };
}

export async function baselines(scenarioId: string) {
  const s = scenarioById(scenarioId);
  if (!s) throw Object.assign(new Error('unknown scenario'), { status: 404 });
  const out: Record<string, Record<string, unknown>> = {};
  for (const m of BASELINES) {
    if (hasCachedCompile(s, m)) out[m] = await compile({ scenario: s, model: m });
  }
  const crossCandidates = [...new Set([WORKER, ...BASELINES])];
  return { baselines: out, cachedCrossModels: crossCandidates.filter((m) => hasCachedCompile(s, m)) };
}

export async function compileStream(body: Body, emit: Emit) {
  const s = scenarioById(body.scenarioId);
  if (!s) throw new Error('unknown scenario');
  const model = body.model ?? LEAD;
  const savedModel = body.fresh ? null : cachedCompileModel(s, model, undefined, body.extra);
  emit({ type: 'start', model: savedModel ?? (USE_OPENAI_LIVE ? LIVE_MODEL : model), saved: !!savedModel });
  // A live compile streams the model's tokens as they arrive. A saved one is loaded whole: nothing is typed out again.
  const compiled = await compile({ scenario: s, model, extra: body.extra, fresh: !!body.fresh, onDelta: (t) => emit({ type: 'delta', text: t }) });
  emit({ type: 'done', compiled });
}

/** The summary of every example the home page compares (written by scripts/gallery.ts from the saved runs). */
export function gallery() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, 'gallery.json'), 'utf8')); } catch { return { laws: [] }; }
}

/** Official documents on file for the Studio dialog: <slug>-A.md (optional earlier version) and <slug>-B.md. */
export function studioSamples() {
  const dir = path.join(DATA, 'policies', 'studio-samples');
  const read = (f: string) => { const raw = fs.readFileSync(path.join(dir, f), 'utf8'); const i = raw.indexOf('\n---\n'); return i >= 0 && i < 3000 ? { head: raw.slice(0, i), text: raw.slice(i + 5).trim() } : { head: '', text: raw.trim() }; };
  const samples: unknown[] = [];
  try {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('-B.md')).sort()) {
      const slug = f.slice(0, -5);
      const b = read(f);
      const a = fs.existsSync(path.join(dir, `${slug}-A.md`)) ? read(`${slug}-A.md`) : null;
      const line = (k: string) => b.head.match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1] ?? '';
      samples.push({ slug, title: line('Title') || line('Issued by').split(',')[0].slice(0, 60) || slug, place: /india/i.test(line('Place')) ? 'india' : 'delhi', before: a?.text ?? '', after: b.text, source: line('Source') });
    }
  } catch { /* no samples on file */ }
  return { samples };
}

/** What a visitor can try instantly on this scenario: saved changes, saved questions to everyone, saved resident chats. */
export function examples(body: Body) {
  const s = scenarioById(body?.scenarioId);
  if (!s) throw Object.assign(new Error('unknown scenario'), { status: 404 });
  const b = (() => { try { return versionText(s, 'B'); } catch { return ''; } })();
  const changes = (Array.isArray(body?.changes) ? body.changes : []).map((t: unknown) => String(t)).slice(0, 12).map((text: string) => ({
    text,
    saved: !!b && [LEAD].some((m) => hasCachedCompile(s, m, undefined, [{ id: 'C', text: amendedText(b, text) }])),
  }));
  return { changes, ...savedTalk(s.id, body?.ctxKey), live: !liveDisabled(), liveModel: LIVE_MODEL };
}

export async function swarmStream(body: Body, emit: Emit) {
  const s = scenarioById(body.scenarioId);
  const a = getCompiled(body.aKey);
  const b = getCompiled(body.bKey);
  if (!s || !a || !b) throw new Error('compile both versions first');
  await runSwarm({ scenario: s, a, b, ctx: body.ctx ?? {}, fresh: !!body.fresh, emit });
}

/** Every streaming endpoint: POST with a JSON body, answered as server-sent events. */
export const STREAMS: Record<string, (body: Body, emit: Emit) => Promise<void>> = {
  '/api/compile': compileStream,
  '/api/swarm': swarmStream,
  '/api/run': (b, e) => handleRun(b, e),
  '/api/opinion': (b, e) => handleOpinion(b, e),
  '/api/studio': (b, e) => handleStudio(b, e),
  '/api/crosscheck': (b, e) => handleCrossCheck(b, e),
  '/api/ask': (b, e) => handleAsk(b, e),
  '/api/poll': (b, e) => handlePoll(b, e),
  '/api/group': (b, e) => handleGroup(b, e),
};
