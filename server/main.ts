import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { CompileEvent, ScenarioInfo, SwarmEvent } from '../shared/types';
import { SCENARIOS, scenarioById } from '../shared/scenarios/index';
import { compile, getCompiled, hasCachedCompile, versionText, DATA } from './compile';
import { runSwarm } from './swarm';
import { LEAD, LIVE_MODEL, BASELINES, USE_OPENAI_LIVE, WORKER } from './claude';
import { handleRun } from './run';
import { handleOpinion } from './opinion';
import { handleStudio, handleCrossCheck, loadSavedStudios } from './studio';

// Optional scenarios register themselves if their data is present.
for (const f of ['india-budget']) {
  try { await import(`../shared/scenarios/${f}.ts`); } catch (e) { if (fs.existsSync(path.join(DATA, '..', 'shared', 'scenarios', `${f}.ts`))) console.warn(`scenario ${f} failed to load:`, (e as Error).message); }
}

loadSavedStudios();

const app = express();
app.use(express.json({ limit: '8mb' }));

function sse<T>(res: express.Response) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  return (e: T) => { res.write(`data: ${JSON.stringify(e)}\n\n`); };
}

app.get('/api/scenarios', (_req, res) => {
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
  res.json({ scenarios: out, models: { lead: LEAD, worker: WORKER, live: LIVE_MODEL, baselines: BASELINES }, noLive: !!process.env.NO_LIVE });
});

app.get('/api/baselines/:scenarioId', async (req, res) => {
  try {
    const s = scenarioById(req.params.scenarioId);
    if (!s) { res.status(404).json({ error: 'unknown scenario' }); return; }
    const baselines: Record<string, Record<string, unknown>> = {};
    for (const m of BASELINES) {
      if (hasCachedCompile(s, m)) baselines[m] = await compile({ scenario: s, model: m });
    }
    const crossCandidates = [...new Set([WORKER, ...BASELINES])];
    const cachedCrossModels = crossCandidates.filter((m) => hasCachedCompile(s, m));
    res.json({ baselines, cachedCrossModels });
  } catch (e) {
    res.status(500).json({ error: String((e as Error).message) });
  }
});

app.post('/api/compile', async (req, res) => {
  const emit = sse<CompileEvent>(res);
  try {
    const s = scenarioById(req.body.scenarioId);
    if (!s) throw new Error('unknown scenario');
    const model = req.body.model ?? LEAD;
    const willReplay = !req.body.fresh && hasCachedCompile(s, model, undefined, req.body.extra);
    emit({ type: 'start', model: willReplay ? model : (USE_OPENAI_LIVE ? LIVE_MODEL : model) });
    const compiled = await compile({ scenario: s, model, extra: req.body.extra, fresh: !!req.body.fresh, onDelta: (t) => emit({ type: 'delta', text: t }) });
    // A saved run returns at once; replay the program the model wrote at reading speed so the audience can see it.
    const first = Object.values(compiled)[0];
    if (first?.cached && first.code) {
      const step = Math.ceil(first.code.length / 70);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (let i = 0; i < first.code.length; i += step) { emit({ type: 'delta', text: first.code.slice(i, i + step), replay: true } as any); await new Promise((r) => setTimeout(r, 75)); }
    }
    emit({ type: 'done', compiled });
  } catch (e) {
    emit({ type: 'error', error: String((e as Error).message) });
  }
  res.end();
});

// Streaming endpoints implemented in their own modules: each gets the request body and an SSE emitter.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const stream = (route: string, handler: (body: any, emit: (e: any) => void) => Promise<void>) => app.post(route, async (req, res) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const emit = sse<any>(res);
  try { await handler(req.body ?? {}, emit); } catch (e) { emit({ type: 'error', error: String((e as Error).message) }); }
  res.end();
});
// Official documents on file for the Studio dialog: <slug>-A.md (optional earlier version) and <slug>-B.md.
app.get('/api/studio/samples', (_req, res) => {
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
  res.json({ samples });
});

stream('/api/run', (b, e) => handleRun(b, e));
stream('/api/opinion', (b, e) => handleOpinion(b, e));
stream('/api/studio', (b, e) => handleStudio(b, e));
stream('/api/crosscheck', (b, e) => handleCrossCheck(b, e));

app.post('/api/swarm', async (req, res) => {
  const emit = sse<SwarmEvent>(res);
  try {
    const s = scenarioById(req.body.scenarioId);
    const a = getCompiled(req.body.aKey);
    const b = getCompiled(req.body.bKey);
    if (!s || !a || !b) throw new Error('compile both versions first');
    await runSwarm({ scenario: s, a, b, ctx: req.body.ctx ?? {}, fresh: !!req.body.fresh, emit });
  } catch (e) {
    emit({ type: 'error', error: String((e as Error).message) });
  }
  res.end();
});

const port = Number(process.env.PORT ?? 8787);
app.listen(port, () => console.log(`enact api on :${port} — scenarios: ${SCENARIOS.map((s) => s.id).join(', ')} — live: ${process.env.NO_LIVE ? 'disabled (NO_LIVE=1)' : LIVE_MODEL}`));
