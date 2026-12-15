// Warms the cache: compiles every version on the lead model and the baselines, prints a scoreboard.
import { SCENARIOS } from '../shared/scenarios/index';
import '../shared/scenarios/india-budget';
import { compile } from './compile';
import { LEAD, BASELINES } from './claude';

const only = process.argv[2];
const models = process.argv[3] ? process.argv[3].split(',') : [LEAD, ...BASELINES];
for (const s of SCENARIOS) {
  if (only && only !== 'all' && s.id !== only) continue;
  await Promise.all(models.map(async (model) => {
    try {
      const set = await compile({ scenario: s, model, fresh: process.env.FRESH === '1', effort: process.env.EFFORT as 'low' | 'medium' | 'high' | undefined });
      for (const c of Object.values(set)) {
        const fails = c.golden?.results.filter((r) => !r.pass).map((r) => `${r.id}:${r.label}`) ?? [];
        console.log(`${s.id} ${c.versionId} ${model}: ${(c.stats.ms / 1000).toFixed(1)}s rules=${c.rules.length} quotes=${c.stats.quotesVerified}/${c.stats.quotesTotal} golden=${c.golden?.passed}/${c.golden?.total} runtimeErrors=${c.stats.runtimeErrors} out=${c.stats.outputTokens}tok ${c.stats.parseError ?? ''}${c.cached ? ' (cached)' : ''}`);
        if (fails.length) console.log('   FAIL ' + fails.join('\n   FAIL '));
      }
    } catch (e) { console.log(`${s.id} ${model}: ERROR ${(e as Error).message.slice(0, 300)}`); }
  }));
}
