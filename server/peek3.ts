import { SCENARIOS } from '../shared/scenarios/index';
import '../shared/scenarios/india-budget';
import { compile } from './compile';
const s = SCENARIOS.find((x) => x.id === 'india-budget')!;
const set = await compile({ scenario: s });
let n = 0, changed = 0, errs = 0;
for (const p of s.personas) {
  const a = set.A.outcomes.default[p.id], b = set.B.outcomes.default[p.id];
  if (a.error || b.error) errs++;
  if (a.amounts.annualTaxINR !== b.amounts.annualTaxINR) changed++;
  if (n++ % 14 === 0) console.log(`${p.occupation} | inc ${(p as any).annualIncomeINR} int ${(p as any).bankInterestIncomeINR} ${(p as any).taxRegime} sr=${(p as any).isSeniorCitizen} | A tax ${a.amounts.annualTaxINR} (${a.status}) → B tax ${b.amounts.annualTaxINR} (${b.status}) ${a.error ?? ''}`);
}
console.log({ total: s.personas.length, changed, errs, rulesA: set.A.rules.length, rulesB: set.B.rules.length, onlyB: set.B.rules.filter((r) => r.versions.length === 1).map((r) => r.plain.slice(0, 90)) });
