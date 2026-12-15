import fs from 'node:fs';
import path from 'node:path';
import type { Reaction } from '../shared/types';
import type { OpinionEvent, OpinionModel } from '../shared/opinion-types';
import { scenarioById } from '../shared/scenarios/index';
import '../shared/scenarios/india-budget';
import { compile, DATA } from './compile';
import { handleOpinion } from './opinion';

function findNewestSwarmReactions(personaIds: Set<string>): { file: string; reactions: Record<string, Reaction> } {
  const cacheDir = path.join(DATA, 'cache');
  const candidates = fs
    .readdirSync(cacheDir)
    .filter((f) => f.startsWith('swarm-') && f.endsWith('.json'))
    .map((f) => {
      const full = path.join(cacheDir, f);
      return { file: f, full, mtimeMs: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const c of candidates) {
    const parsed = JSON.parse(fs.readFileSync(c.full, 'utf8')) as { reactions?: Record<string, Reaction> };
    const reactions = parsed.reactions ?? {};
    const ids = Object.keys(reactions);
    if (ids.length > 0 && ids.every((id) => personaIds.has(id))) {
      return { file: c.file, reactions };
    }
  }
  throw new Error('No matching swarm-*.json found in data/cache');
}

function pct(n: number, d: number): string {
  return d > 0 ? `${((n / d) * 100).toFixed(1)}%` : 'n/a';
}

async function main() {
  const scenario = scenarioById('delhi-grap');
  if (!scenario) throw new Error('scenario delhi-grap not found');

  const tCompile = Date.now();
  const compiled = await compile({ scenario, model: 'claude-fable-5-2' });
  const a = compiled['A'];
  const b = compiled['B'];
  if (!a || !b) throw new Error('expected compiled versions A and B');
  console.log(`compiled delhi-grap (cached=${Boolean(a.cached)}) in ${Date.now() - tCompile}ms: A=${a.key}, B=${b.key}`);

  const personaIds = new Set(scenario.personas.map((p) => p.id));
  const { file, reactions } = findNewestSwarmReactions(personaIds);
  console.log(`loaded ${Object.keys(reactions).length} reactions from ${file}`);

  const events: OpinionEvent[] = [];
  const tOp = Date.now();
  await handleOpinion(
    {
      scenarioId: scenario.id,
      aKey: a.key,
      bKey: b.key,
      ctx: { stage: 4 },
      reactions,
      mock: true,
    },
    (e) => events.push(e),
  );
  const wallMs = Date.now() - tOp;

  const errEv = events.find((e) => e.type === 'error');
  if (errEv && errEv.type === 'error') {
    throw new Error(`handleOpinion emitted error: ${errEv.error}`);
  }

  const doneEv = events.find((e) => e.type === 'done');
  if (!doneEv || doneEv.type !== 'done') {
    throw new Error('handleOpinion did not emit done event');
  }

  const m: OpinionModel = doneEv.model;
  const totalCrowd = m.crowd.counts.support + m.crowd.counts.mixed + m.crowd.counts.oppose;
  if (m.crowd.stance.length !== scenario.crowd.length) {
    throw new Error(`crowd.stance length ${m.crowd.stance.length} !== ${scenario.crowd.length}`);
  }
  if (m.crowd.comply.length !== scenario.crowd.length) {
    throw new Error(`crowd.comply length ${m.crowd.comply.length} !== ${scenario.crowd.length}`);
  }
  if (totalCrowd !== scenario.crowd.length) {
    throw new Error(`crowd counts sum ${totalCrowd} !== ${scenario.crowd.length}`);
  }
  if (!m.mock) throw new Error('expected mock: true');
  if (m.cached) throw new Error('expected mock run not to be cached');
  const mockCacheFile = path.join(DATA, 'cache', `opinion-${m.key}.json`);
  if (fs.existsSync(mockCacheFile)) {
    throw new Error(`mock output should never be cached, but ${mockCacheFile} exists`);
  }

  console.log('\n--- OpinionModel (MOCK) ---');
  console.log(`model: ${m.model} | key: ${m.key} | mock: ${m.mock} | runtimeErrors: ${m.runtimeErrors}`);
  console.log(`split: train=${m.train.n}, test=${m.test.n} (heldOut=${pct(m.test.n, m.train.n + m.test.n)})`);
  console.log(`train stance accuracy: ${m.train.stanceCorrect}/${m.train.n} (${pct(m.train.stanceCorrect, m.train.n)})`);
  console.log(`test  stance accuracy: ${m.test.stanceCorrect}/${m.test.n} (${pct(m.test.stanceCorrect, m.test.n)})`);
  console.log(`test  comply accuracy: ${m.test.complyCorrect}/${m.test.n} (${pct(m.test.complyCorrect, m.test.n)})`);
  console.log(`baseline (${m.baseline.stance}): ${m.baseline.correct}/${m.test.n} (${pct(m.baseline.correct, m.test.n)})`);
  console.log(`crowd (${scenario.crowd.length}):`, m.crowd.counts);
  console.log(`timing: model.ms=${m.ms}ms, wall=${wallMs}ms`);
  console.log(`events emitted: ${events.map((e) => e.type).join(', ')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
