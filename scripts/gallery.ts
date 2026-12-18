// Summarises every example from its saved runs into data/gallery.json: the home page compares the laws and shows
// their loopholes from it without running anything. Run after building or re-seeding an example:  npx tsx scripts/gallery.ts
import fs from 'node:fs';
import path from 'node:path';
import type { Compiled, Outcome, OutcomeStatus, SwarmResult } from '../shared/types';
import { SCENARIOS } from '../shared/scenarios/index';
import '../shared/scenarios/india-budget';
import { loadSavedStudios } from '../server/studio';
import { compile, hasCachedCompile, keyOf, DATA } from '../server/compile';
import { swarmCacheFile } from '../server/swarm';
import { LEAD } from '../server/claude';

const STATUS_OF: Record<string, OutcomeStatus> = { u: 'unaffected', r: 'restricted', p: 'prohibited', e: 'exempt', b: 'benefited' };
const differs = (a: Outcome, b: Outcome) => a.status !== b.status || JSON.stringify(a.flags) !== JSON.stringify(b.flags) || JSON.stringify(a.amounts) !== JSON.stringify(b.amounts);

await loadSavedStudios();
const out: unknown[] = [];
for (const s of SCENARIOS) {
  if (!hasCachedCompile(s, LEAD)) { console.log(`skip ${s.id}: no saved compile`); continue; }
  const set = await compile({ scenario: s });
  const A = set.A as Compiled, B = set.B as Compiled;
  const ctx = Object.fromEntries(s.controls.map((c) => [c.key, c.default]));
  const k = keyOf(s.controls, ctx);
  const ca = A.crowd![k], cb = B.crowd![k];
  const get = (co: typeof ca, i: number): Outcome => {
    const flags: Record<string, boolean> = {}, amounts: Record<string, number> = {};
    for (const f in co.flags) flags[f] = co.flags[f][i] === '1';
    for (const f in co.amounts) amounts[f] = co.amounts[f][i];
    return { status: STATUS_OF[co.status[i]] ?? 'unaffected', flags, amounts, effects: [] };
  };
  let worse = 0, better = 0, money = 0;
  const dms: number[] = [];
  const bySector = new Map<string, { n: number; hit: number }>();
  s.crowd.forEach((p, i) => {
    const oa = get(ca, i), ob = get(cb, i);
    const ia = s.impact(p, oa), ib = s.impact(p, ob);
    const dm = ib.moneyINR - ia.moneyINR;
    if (dm) { money += dm; dms.push(dm); }
    const sec = String(p.archetype ?? p.occupation);
    const e = bySector.get(sec) ?? { n: 0, hit: 0 };
    e.n++;
    const dPain = ib.pain - ia.pain;
    if (differs(oa, ob) && (dm !== 0 || Math.abs(dPain) > 1e-6 || oa.status !== ob.status)) {
      const w = dm !== 0 ? dm < 0 : dPain > 1e-6 || (dPain === 0 && ob.status !== 'unaffected' && oa.status === 'unaffected');
      if (w) worse++; else better++;
      e.hit++;
    }
    bySector.set(sec, e);
  });
  dms.sort((x, y) => x - y);
  const top = [...bySector.entries()].filter(([, v]) => v.n >= 20).sort((x, y) => y[1].hit / y[1].n - x[1].hit / x[1].n)[0];
  const swf = swarmCacheFile(s, A, B, ctx);
  const sw = fs.existsSync(swf) ? (JSON.parse(fs.readFileSync(swf, 'utf8')) as SwarmResult) : null;
  const rs = sw ? Object.values(sw.reactions) : [];
  const persona = (id: string) => s.personas.find((p) => p.id === id);
  out.push({
    id: s.id, title: s.title, place: s.place, n: s.crowd.length, worse, better, money, moneyUnit: s.moneyUnit, medianMoney: dms.length ? dms[Math.floor(dms.length / 2)] : 0,
    topGroup: top && top[1].hit ? { label: top[0], share: top[1].hit / top[1].n } : null,
    rules: B.rules.length, quotes: [B.stats.quotesVerified, B.stats.quotesTotal], model: B.model,
    stance: sw ? { support: rs.filter((r) => r.stance === 'support').length, mixed: rs.filter((r) => r.stance === 'mixed').length, oppose: rs.filter((r) => r.stance === 'oppose').length } : null,
    headline: sw?.synthesis.headline ?? '',
    loopholes: (sw?.synthesis.loopholes ?? []).map((l) => {
      const p = l.personaIds.map(persona).find((x) => x && sw!.reactions[x.id]?.workaround);
      return { title: l.title, severity: l.severity, clauseGap: l.clauseGap, mechanism: l.mechanism, n: l.personaIds.length, who: p ? { id: p.id, name: p.name, occupation: p.occupation, said: sw!.reactions[p.id].workaround } : null };
    }),
  });
  console.log(`${s.id}: ${worse} worse, ${better} better, ${sw ? sw.synthesis.loopholes.length + ' loopholes' : 'no interviews'}`);
}
fs.writeFileSync(path.join(DATA, 'gallery.json'), JSON.stringify({ generatedAt: new Date().toISOString(), laws: out }, null, 1));
console.log(`wrote data/gallery.json (${out.length} laws)`);
