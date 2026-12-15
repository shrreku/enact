import { performance } from 'node:perf_hooks';
import { scenarioById } from '../shared/scenarios/index';
import type { Outcome, OutcomeStatus, Persona } from '../shared/types';
import type { RunEvent, RunRule, Sample } from '../shared/run-types';
import { getCompiled, makeEvaluator } from './compile';

interface EvalRow {
  before: OutcomeStatus;
  after: OutcomeStatus;
  changed: boolean;
  ruleIds: string[];
  text: string;
}

const SKIP_KEYS = new Set([
  'id', 'name', 'lon', 'lat', 'occupation', 'locality', 'archetype', 'group',
]);

const VEH_LABELS: Record<string, string> = {
  two_wheeler: '2-wheeler',
  car: 'car',
  taxi: 'cab',
  auto_rickshaw: 'auto',
  lgv_goods: 'LGV',
  mgv_goods: 'MGV',
  truck_hgv: 'HGV truck',
  bus: 'bus',
};

const humanize = (s: string) => s.replace(/_/g, ' ');

function fmtINR(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e7) return `₹${(a / 1e7).toFixed(2).replace(/\.00$/, '')}Cr`;
  if (a >= 1e5) return `₹${(a / 1e5).toFixed(1).replace(/\.0$/, '')}L`;
  if (a >= 1e3) return `₹${Math.round(a / 1e3)}k`;
  return `₹${Math.round(a)}`;
}

function formatFacts(p: Persona): string {
  const rec = p as Record<string, unknown>;
  const parts: string[] = [];

  // India-budget style taxpayer
  if (typeof rec.annualIncomeINR === 'number' && typeof rec.taxRegime === 'string') {
    parts.push(`income ${fmtINR(rec.annualIncomeINR)}`);
    parts.push(`regime ${rec.taxRegime}`);
    if (typeof rec.incomeType === 'string') parts.push(`type ${humanize(rec.incomeType)}`);
    const agri = typeof rec.agriculturalIncomeINR === 'number' ? rec.agriculturalIncomeINR : 0;
    const interest = typeof rec.bankInterestIncomeINR === 'number' ? rec.bankInterestIncomeINR : 0;
    const rent = typeof rec.monthlyRentPaidINR === 'number' ? rec.monthlyRentPaidINR : 0;
    const ded = rec.deductions && typeof rec.deductions === 'object'
      ? Object.values(rec.deductions as Record<string, number>).reduce((a, b) => a + (Number(b) || 0), 0)
      : 0;
    if (rec.isSeniorCitizen === true) parts.push(`senior ${p.age}y`);
    else if (agri > 0) parts.push(`agri ${fmtINR(agri)}`);
    else if (ded > 0) parts.push(`deductions ${fmtINR(ded)}`);
    else if (interest > 0) parts.push(`interest ${fmtINR(interest)}`);
    else if (rent > 0) parts.push(`rent ${fmtINR(rent)}/mo`);
    return parts.slice(0, 4).join(' · ');
  }

  // Delhi GRAP style resident
  if (rec.vehicle && typeof rec.vehicle === 'object') {
    const v = rec.vehicle as Record<string, unknown>;
    if (v.type && v.type !== 'none') {
      const bs = v.bsNorm && v.bsNorm !== 'NA' ? `${v.bsNorm} ` : '';
      const fuel = v.fuel && v.fuel !== 'none' ? `${v.fuel} ` : '';
      const label = VEH_LABELS[String(v.type)] ?? humanize(String(v.type));
      parts.push(`vehicle ${bs}${fuel}${label}`.trim());
      if (v.registeredIn && v.registeredIn !== 'NA') {
        parts.push(`reg ${String(v.registeredIn)}`);
      }
      if (v.carriesEssentialGoods === true) {
        parts.push('cargo essentials');
      } else if (typeof v.ageYears === 'number' && v.ageYears >= 10) {
        parts.push(`vehAge ${v.ageYears}y`);
      }
    }
    if (typeof rec.construction === 'string' && rec.construction !== 'none') {
      parts.push(`site ${humanize(rec.construction)}`);
    }
    if (rec.usesDieselGenerator === true) {
      parts.push('DG set yes');
    }
    const health = rec.health as Record<string, unknown> | undefined;
    if (health?.disability === true) parts.push('adapted car');
    else if (health?.respiratory === true) parts.push('health respiratory');

    if (typeof rec.residesIn === 'string' && rec.residesIn !== 'Delhi') {
      parts.push(`NCR ${rec.residesIn}${rec.worksInDelhi ? '→DL' : ' local'}`);
    }
    const children = rec.children as Record<string, unknown> | undefined;
    if (children && Number(children.count) > 0 && children.youngestClass !== null && children.youngestClass !== undefined) {
      const cls = Number(children.youngestClass);
      parts.push(`child ${cls === 0 ? 'KG' : `class ${cls}`}`);
    }
    if (parts.length < 3 && typeof rec.commuteMode === 'string' && rec.commuteMode !== 'own_vehicle') {
      parts.push(`commute ${humanize(rec.commuteMode)}`);
    }
    if (parts.length < 3 && typeof rec.sector === 'string') {
      parts.push(`sector ${humanize(rec.sector)}`);
    }
    if (parts.length < 3 && typeof p.monthlyIncomeINR === 'number' && p.monthlyIncomeINR > 0) {
      parts.push(`income ${fmtINR(p.monthlyIncomeINR)}/mo`);
    }
    if (parts.length < 4 && rec.dailyWage === true) {
      parts.push('wage daily');
    }
    if (parts.length > 0) return parts.slice(0, 4).join(' · ');
  }

  // Generic fallback for any scenario schema
  for (const [k, val] of Object.entries(rec)) {
    if (SKIP_KEYS.has(k) || val === null || val === undefined || val === false || val === '' || val === 'none' || val === 0) continue;
    if (typeof val === 'object') continue;
    parts.push(`${k} ${typeof val === 'boolean' ? 'yes' : humanize(String(val))}`);
    if (parts.length >= 4) break;
  }
  return parts.join(' · ');
}

function differs(a: Outcome, b: Outcome): boolean {
  return (
    a.status !== b.status ||
    JSON.stringify(a.flags) !== JSON.stringify(b.flags) ||
    JSON.stringify(a.amounts) !== JSON.stringify(b.amounts)
  );
}

function pickSamples(
  indices: number[],
  crowd: Persona[],
  rows: EvalRow[],
  limit = 3,
): Sample[] {
  const changedWithRule: number[] = [];
  const changedOther: number[] = [];
  const activeWithRule: number[] = [];
  const rest: number[] = [];

  for (const idx of indices) {
    const r = rows[idx];
    if (r.changed && r.ruleIds.length > 0) changedWithRule.push(idx);
    else if (r.changed) changedOther.push(idx);
    else if (r.ruleIds.length > 0) activeWithRule.push(idx);
    else rest.push(idx);
  }

  const chosen: number[] = [];
  const seenRule = new Set<string>();

  const takeFrom = (pool: number[], preferDistinctRule: boolean) => {
    if (chosen.length >= limit || pool.length === 0) return;
    const deferred: number[] = [];
    for (const idx of pool) {
      if (chosen.length >= limit) break;
      const primary = rows[idx].ruleIds[0];
      if (preferDistinctRule && primary && seenRule.has(primary)) {
        deferred.push(idx);
        continue;
      }
      chosen.push(idx);
      if (primary) seenRule.add(primary);
    }
    for (const idx of deferred) {
      if (chosen.length >= limit) break;
      chosen.push(idx);
    }
  };

  takeFrom(changedWithRule, true);
  takeFrom(changedOther, false);
  takeFrom(activeWithRule, true);
  takeFrom(rest, false);

  return chosen.map((index) => {
    const p = crowd[index];
    const r = rows[index];
    return {
      index,
      name: p.name,
      occupation: p.occupation,
      locality: p.locality,
      facts: formatFacts(p),
      before: r.before,
      after: r.after,
      changed: r.changed,
      ruleIds: r.ruleIds,
      text: r.text,
    };
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleRun(body: any, emit: (e: RunEvent) => void): Promise<void> {
  const scenarioId = typeof body?.scenarioId === 'string' ? body.scenarioId : '';
  const baseKey = typeof body?.baseKey === 'string' ? body.baseKey : '';
  const targetKey = typeof body?.targetKey === 'string' ? body.targetKey : '';
  const ctx: Record<string, string | number> =
    body?.ctx && typeof body.ctx === 'object' ? (body.ctx as Record<string, string | number>) : {};
  const paceMs =
    typeof body?.paceMs === 'number' && Number.isFinite(body.paceMs) && body.paceMs >= 0
      ? body.paceMs
      : 6500;

  const scenario = scenarioById(scenarioId);
  const base = getCompiled(baseKey);
  const target = getCompiled(targetKey);
  if (!scenario || !base || !target) {
    emit({ type: 'error', error: 'compile first' });
    return;
  }

  const ev = makeEvaluator(target.code);
  const crowd = scenario.crowd;
  const n = crowd.length;

  const rules: RunRule[] = target.rules.map((r) => ({
    id: r.id,
    clause: r.clause,
    plain: r.plain,
  }));
  const ruleIdx = new Map<string, number>();
  rules.forEach((r, i) => ruleIdx.set(r.id, i));

  // 1. Execute for real, unpaced, on every resident in scenario.crowd.
  const rows = new Array<EvalRow>(n);
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    const p = crowd[i];
    const ob = ev(p, ctx, base.versionId);
    const ot = ev(p, ctx, target.versionId);
    const changed = differs(ob, ot);
    const seen = new Set<string>();
    const ruleIds: string[] = [];
    for (const eff of ot.effects) {
      if (eff && typeof eff.ruleId === 'string' && !seen.has(eff.ruleId)) {
        seen.add(eff.ruleId);
        ruleIds.push(eff.ruleId);
      }
    }
    rows[i] = {
      before: ob.status,
      after: ot.status,
      changed,
      ruleIds,
      text: ot.effects[0]?.text ?? '',
    };
  }
  const rawExecMs = performance.now() - t0;
  const execMs = Math.max(1, Math.round(rawExecMs));
  const microsPerResident = n > 0 ? Math.max(1, Math.round((rawExecMs * 1000) / n)) : 0;

  emit({
    type: 'start',
    n,
    base: base.versionId,
    target: target.versionId,
    execMs,
    microsPerResident,
    rules,
  });

  // 2. Order residents west-to-east (ascending lon), split into ~90 batches, emit paced over paceMs.
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => (crowd[a].lon ?? 0) - (crowd[b].lon ?? 0),
  );

  const numBatches = Math.min(90, Math.max(1, n));
  const batches: number[][] = [];
  for (let b = 0; b < numBatches; b++) {
    const start = Math.floor((b * n) / numBatches);
    const end = Math.floor(((b + 1) * n) / numBatches);
    if (end > start) batches.push(order.slice(start, end));
  }

  const ruleCounts = new Array<number>(rules.length).fill(0);
  let done = 0;
  let changedTotal = 0;
  const paceStart = performance.now();

  for (let b = 0; b < batches.length; b++) {
    if (b > 0 && paceMs > 0 && batches.length > 1) {
      const targetWall = paceStart + (b / (batches.length - 1)) * paceMs;
      const wait = targetWall - performance.now();
      if (wait > 1) await sleep(wait);
    }

    const indices = batches[b];
    for (const idx of indices) {
      const r = rows[idx];
      if (r.changed) changedTotal++;
      for (const rid of r.ruleIds) {
        const ri = ruleIdx.get(rid);
        if (ri !== undefined) ruleCounts[ri]++;
      }
    }
    done += indices.length;

    const samples = pickSamples(indices, crowd, rows, 3);
    emit({
      type: 'batch',
      done,
      indices,
      changed: changedTotal,
      ruleCounts: ruleCounts.slice(),
      samples,
    });
  }

  const rulesFired = ruleCounts.filter((c) => c > 0).length;
  emit({
    type: 'done',
    n,
    changed: changedTotal,
    execMs,
    ruleCounts: ruleCounts.slice(),
    rulesFired,
    rulesTotal: rules.length,
  });
}
