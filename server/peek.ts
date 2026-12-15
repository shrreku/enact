import { SCENARIOS } from '../shared/scenarios/index';
import { compile } from './compile';
const s = SCENARIOS.find((x) => x.id === (process.argv[2] ?? 'delhi-grap'))!;
const k = process.argv[3] ?? 'stage=4';
const set = await compile({ scenario: s, model: process.argv[4] });
const a = set.A, b = set.B;
const on = (f: Record<string, boolean>) => Object.keys(f).filter((x) => f[x]).join(',') || '-';
let n = 0; const kinds: Record<string, number> = {};
for (const p of s.personas) {
  const oa = a.outcomes[k][p.id], ob = b.outcomes[k][p.id];
  const fd = JSON.stringify(oa.flags) !== JSON.stringify(ob.flags), sd = oa.status !== ob.status;
  if (!fd && !sd) continue;
  const kind = fd ? 'flags:' + Object.keys({ ...oa.flags, ...ob.flags }).filter((x) => !!oa.flags[x] !== !!ob.flags[x]).join('+') : 'status-only';
  kinds[kind] = (kinds[kind] ?? 0) + 1;
  if (n++ < 9) { const v = (p as any).vehicle; console.log(`${p.name} | ${p.occupation} | ${(p as any).residesIn} ${v.type}/${v.fuel}/${v.bsNorm}/${v.registeredIn} ess=${v.carriesEssentialGoods}\n   A ${oa.status} [${on(oa.flags)}] ${oa.effects.map((e) => e.ruleId).join(',')}\n   B ${ob.status} [${on(ob.flags)}] ${ob.effects.map((e) => e.ruleId).join(',')}`); }
}
console.log(kinds);
