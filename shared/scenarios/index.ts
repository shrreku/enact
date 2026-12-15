import type { Control, GoldenCase, Impact, Outcome, Persona } from '../types';
import { DELHI_CROWD, DELHI_PERSONAS, DELHI_SCHEMA_DOC, type DelhiPersona } from './delhi-personas';

export interface ScenarioDef {
  id: string;
  title: string;
  blurb: string;
  provenance: string;
  place: string;
  geo: { file: string; idProp: string; nameProp: string; groupFile?: string; groupProp?: string };
  controls: Control[];
  personas: Persona[];
  /** Wider population for statistics and the map; never sent to a language model. */
  crowd: Persona[];
  schemaDoc: string;
  ctxDoc: string;
  outcomeDoc: string;
  flagLabels: Record<string, string>;
  amountLabels: Record<string, string>;
  moneyUnit: string;
  smog: boolean;
  versionFiles: { id: string; label: string; file: string }[];
  golden: GoldenCase[];
  /** Fixed cost model. The language model never produces these numbers. */
  impact(p: Persona, o: Outcome): Impact;
  /** Built at run time from an uploaded document: the model designed the residents' schema and wrote their generator. */
  dynamic?: boolean;
  studio?: import('../studio-types').StudioMeta;
}

// ───────────────────────── Delhi · GRAP ─────────────────────────

const VEH_WEIGHT: Record<string, number> = { none: 0, two_wheeler: 0.3, car: 1, taxi: 1.6, auto_rickshaw: 0.6, lgv_goods: 2.2, mgv_goods: 4, truck_hgv: 8, bus: 5 };
const FUEL_FACTOR: Record<string, number> = { none: 0, petrol: 1, diesel: 1.6, cng: 0.35, lng: 0.4, electric: 0 };
const BS_FACTOR: Record<string, number> = { NA: 1, BS3: 2.2, BS4: 1.5, BS6: 0.6 };

function delhiImpact(pp: Persona, o: Outcome): Impact {
  const p = pp as DelhiPersona;
  const daily = p.monthlyIncomeINR / 26;
  const f = o.flags || {};
  let money = 0;
  let commute = 0;
  const drivesForLiving = p.vehicle.commercial;
  if (f.vehicleBanned) {
    if (drivesForLiving) money -= daily; // cannot ply: the day's earnings are gone
    else if (p.commuteMode === 'own_vehicle') { commute += Math.round(Math.max(20, p.commuteKm * 1.4)); money -= Math.round(p.commuteKm * 9); } // switch to metro / cab
  }
  if (f.workStopped) money -= p.dailyWage ? daily : daily * 0.4;
  money = Math.max(money, -daily);
  const vehW = VEH_WEIGHT[p.vehicle.type] * FUEL_FACTOR[p.vehicle.fuel] * BS_FACTOR[p.vehicle.bsNorm] * Math.min(3, 0.5 + p.commuteKm / 60);
  const siteW = p.construction !== 'none' ? 1.5 : 0;
  const dgW = p.usesDieselGenerator ? 2.5 : 0;
  const weight = vehW + siteW + dgW;
  const still = (f.vehicleBanned ? 0 : vehW) + (f.workStopped ? 0 : siteW) + (f.dgSetRestricted ? dgW * 0.3 : dgW);
  const pain = Math.min(1, (daily > 0 ? -money / daily : 0) * 0.85 + Math.min(1, commute / 80) * 0.5 + (f.schoolHybrid ? 0.08 : 0));
  return { moneyINR: Math.round(money), commuteDeltaMin: commute, emissions: still, emissionsWeight: weight, pain };
}

const G_BASE: Record<string, unknown> = {
  name: 'Test resident', age: 40, occupation: 'Test', locality: 'Delhi', residesIn: 'Delhi', worksInDelhi: true, monthlyIncomeINR: 30000, dailyWage: false,
  sector: 'retail', employer: 'self', canWorkFromHome: false, essentialService: false,
  vehicle: { type: 'none', fuel: 'none', bsNorm: 'NA', ageYears: 0, registeredIn: 'NA', commercial: false, carriesEssentialGoods: false },
  commuteMode: 'bus', commuteKm: 10, construction: 'none', usesDieselGenerator: false, children: { count: 0, youngestClass: null },
  health: { respiratory: false, senior: false, disability: false },
};
const veh = (v: Record<string, unknown>) => ({ ...(G_BASE.vehicle as object), ageYears: 6, ...v });

type Both = { label: string; stage: number; persona: Record<string, unknown>; a: Record<string, boolean>; b: Record<string, boolean>; whyA: string; whyB: string };
const BOTH: Both[] = [
  { label: 'BS-IV diesel car, Delhi, Stage III', stage: 3, persona: { commuteMode: 'own_vehicle', vehicle: veh({ type: 'car', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'DL' }) }, a: { vehicleBanned: true }, b: { vehicleBanned: true }, whyA: 'III.4 bans BS-IV diesel LMVs in Delhi', whyB: 'III.4 bans BS-IV diesel LMVs in Delhi' },
  { label: 'Same BS-IV diesel car, but only Stage II in force', stage: 2, persona: { commuteMode: 'own_vehicle', vehicle: veh({ type: 'car', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'DL' }) }, a: { vehicleBanned: false }, b: { vehicleBanned: false }, whyA: 'the LMV restriction is a Stage III action', whyB: 'the LMV restriction is a Stage III action' },
  { label: 'BS-III petrol car adapted for a person with disability', stage: 3, persona: { commuteMode: 'own_vehicle', health: { respiratory: false, senior: false, disability: true }, vehicle: veh({ type: 'car', fuel: 'petrol', bsNorm: 'BS3', registeredIn: 'DL' }) }, a: { vehicleBanned: false }, b: { vehicleBanned: false }, whyA: 'Note to III.4 exempts adapted vehicles of persons with disabilities', whyB: 'Note to III.4 exempts adapted vehicles of persons with disabilities' },
  { label: 'BS-IV petrol car, Stage IV', stage: 4, persona: { commuteMode: 'own_vehicle', vehicle: veh({ type: 'car', fuel: 'petrol', bsNorm: 'BS4', registeredIn: 'DL' }) }, a: { vehicleBanned: false }, b: { vehicleBanned: false }, whyA: 'only BS-III petrol is restricted; BS-IV petrol is not', whyB: 'only BS-III petrol is restricted; BS-IV petrol is not' },
  { label: 'BS-III petrol two-wheeler, Stage IV', stage: 4, persona: { commuteMode: 'own_vehicle', vehicle: veh({ type: 'two_wheeler', fuel: 'petrol', bsNorm: 'BS3', registeredIn: 'DL' }) }, a: { vehicleBanned: false }, b: { vehicleBanned: false }, whyA: 'III.4 covers LMVs (4 wheelers) only', whyB: 'III.4 covers LMVs (4 wheelers) only' },
  { label: 'Sonipat resident, BS-IV diesel car, never enters Delhi', stage: 3, persona: { residesIn: 'Sonipat', worksInDelhi: false, commuteMode: 'own_vehicle', vehicle: veh({ type: 'car', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'HR' }) }, a: { vehicleBanned: false }, b: { vehicleBanned: true }, whyA: 'III.4 lists Gurugram, Faridabad, Ghaziabad, Gautam Budh Nagar only', whyB: 'III.4 now adds Sonipat as an HVD district' },
  { label: 'Gurugram resident, BS-IV diesel car, never enters Delhi', stage: 3, persona: { residesIn: 'Gurugram', worksInDelhi: false, commuteMode: 'own_vehicle', vehicle: veh({ type: 'car', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'HR' }) }, a: { vehicleBanned: true }, b: { vehicleBanned: true }, whyA: 'III.4 lists Gurugram', whyB: 'III.4 lists Gurugram' },
  { label: 'Delhi-registered BS-IV diesel MGV carrying essentials', stage: 3, persona: { sector: 'logistics', commuteMode: 'own_vehicle', vehicle: veh({ type: 'mgv_goods', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'DL', commercial: true, carriesEssentialGoods: true }) }, a: { vehicleBanned: false }, b: { vehicleBanned: true }, whyA: 'III.5 excepts vehicles carrying essential commodities', whyB: 'III.5 no longer carries the essential-commodities exception' },
  { label: 'UP-registered BS-IV diesel MGV, general freight, entering Delhi', stage: 3, persona: { residesIn: 'Ghaziabad', sector: 'logistics', commuteMode: 'own_vehicle', vehicle: veh({ type: 'mgv_goods', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'UP', commercial: true }) }, a: { vehicleBanned: false }, b: { vehicleBanned: true }, whyA: 'III.5 covers Delhi-registered MGVs only; III.6 covers outside LCVs only', whyB: 'new III.6 stops outside-registered BS-IV diesel MGVs entering Delhi' },
  { label: 'Haryana-registered BS-IV diesel LGV carrying vegetables into Delhi', stage: 3, persona: { residesIn: 'Gurugram', sector: 'logistics', commuteMode: 'own_vehicle', vehicle: veh({ type: 'lgv_goods', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'HR', commercial: true, carriesEssentialGoods: true }) }, a: { vehicleBanned: false }, b: { vehicleBanned: true }, whyA: 'III.6 excepts LCVs carrying essential commodities', whyB: 'III.7 has no essential-commodities exception' },
  { label: 'Delhi-registered BS-IV diesel LGV, general goods', stage: 3, persona: { sector: 'retail', commuteMode: 'own_vehicle', vehicle: veh({ type: 'lgv_goods', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'DL', commercial: true }) }, a: { vehicleBanned: false }, b: { vehicleBanned: false }, whyA: 'the LCV entry bar applies to vehicles registered outside Delhi', whyB: 'the LGV entry bar applies to vehicles registered outside Delhi' },
  { label: 'BS-IV diesel truck, general freight, Stage III', stage: 3, persona: { residesIn: 'Faridabad', sector: 'logistics', commuteMode: 'own_vehicle', vehicle: veh({ type: 'truck_hgv', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'HR', commercial: true }) }, a: { vehicleBanned: false }, b: { vehicleBanned: false }, whyA: 'truck entry is stopped only at Stage IV', whyB: 'truck entry is stopped only at Stage IV' },
  { label: 'Same BS-IV diesel truck, Stage IV', stage: 4, persona: { residesIn: 'Faridabad', sector: 'logistics', commuteMode: 'own_vehicle', vehicle: veh({ type: 'truck_hgv', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'HR', commercial: true }) }, a: { vehicleBanned: true }, b: { vehicleBanned: true }, whyA: 'IV.1 stops truck entry into Delhi', whyB: 'IV.1 stops HGV entry into Delhi' },
  { label: 'BS-IV diesel truck carrying essentials, Stage IV', stage: 4, persona: { residesIn: 'Faridabad', sector: 'logistics', commuteMode: 'own_vehicle', vehicle: veh({ type: 'truck_hgv', fuel: 'diesel', bsNorm: 'BS4', registeredIn: 'HR', commercial: true, carriesEssentialGoods: true }) }, a: { vehicleBanned: false }, b: { vehicleBanned: true }, whyA: 'IV.1 excepts trucks carrying essential commodities', whyB: 'IV.1 no longer excepts essential commodities' },
  { label: 'BS-VI diesel truck, general freight, Stage IV', stage: 4, persona: { residesIn: 'Ghaziabad', sector: 'logistics', commuteMode: 'own_vehicle', vehicle: veh({ type: 'truck_hgv', fuel: 'diesel', bsNorm: 'BS6', registeredIn: 'UP', commercial: true }) }, a: { vehicleBanned: false }, b: { vehicleBanned: false }, whyA: 'IV.1 permits BS-VI diesel trucks', whyB: 'IV.1 permits BS-VI diesel trucks' },
  { label: 'CNG auto-rickshaw, Stage IV', stage: 4, persona: { sector: 'transport', commuteMode: 'own_vehicle', vehicle: veh({ type: 'auto_rickshaw', fuel: 'cng', bsNorm: 'BS4', registeredIn: 'DL', commercial: true }) }, a: { vehicleBanned: false }, b: { vehicleBanned: false }, whyA: 'no clause restricts CNG three-wheelers', whyB: 'no clause restricts CNG three-wheelers' },
  { label: 'Highway (linear public project) worker, Stage III', stage: 3, persona: { sector: 'construction', dailyWage: true, construction: 'public_linear' }, a: { workStopped: false }, b: { workStopped: false }, whyA: 'III.1(iii) keeps linear public projects running', whyB: 'III.1(iii) keeps linear public projects running' },
  { label: 'Same highway worker, Stage IV', stage: 4, persona: { sector: 'construction', dailyWage: true, construction: 'public_linear' }, a: { workStopped: true }, b: { workStopped: true }, whyA: 'IV.3 extends the C&D ban to linear public projects', whyB: 'IV.3 extends the C&D ban to linear public projects' },
];

const DELHI_GOLDEN: GoldenCase[] = BOTH.flatMap((g, i) => [
  { id: `g${i + 1}a`, label: g.label, version: 'A', ctx: { stage: g.stage }, persona: { ...G_BASE, ...g.persona }, expect: { flags: g.a }, why: g.whyA },
  { id: `g${i + 1}b`, label: g.label, version: 'B', ctx: { stage: g.stage }, persona: { ...G_BASE, ...g.persona }, expect: { flags: g.b }, why: g.whyB },
]);

const delhi: ScenarioDef = {
  id: 'delhi-grap',
  title: 'Delhi-NCR · GRAP air-emergency rules',
  blurb: 'CAQM Graded Response Action Plan: the 21.11.2025 revision against the 29.09.2026 revision.',
  provenance: 'Official CAQM schedule PDFs from caqm.nic.in, text extracted verbatim. Residents are synthetic.',
  place: 'Delhi',
  geo: { file: 'Delhi_Wards.geojson', idProp: 'Ward_No', nameProp: 'Ward_Name', groupFile: 'delhi_1997-2012_district.json', groupProp: 'DISTRICT' },
  controls: [{ key: 'stage', label: 'GRAP stage in force', default: 4, options: [{ value: 1, label: 'I · Poor' }, { value: 2, label: 'II · Very poor' }, { value: 3, label: 'III · Severe' }, { value: 4, label: 'IV · Severe+' }] }],
  personas: DELHI_PERSONAS,
  crowd: DELHI_CROWD,
  schemaDoc: DELHI_SCHEMA_DOC,
  ctxDoc: `ctx = { stage: 1 | 2 | 3 | 4 }  // the GRAP stage currently invoked. Stages are cumulative: when a stage is in force, the actions of every lower stage stay in force too.`,
  outcomeDoc: `flags (set every one, true or false):
  vehicleBanned    — a binding provision means this resident may not ply / enter with their vehicle where they normally drive it
  workStopped      — the activity or site they earn their living from is ordered shut or banned
  schoolHybrid     — their youngest child's class is moved to hybrid / online by a mandatory ("shall", "mandatorily") provision that applies where they live
  wfhApplies       — a work-from-home or staggered-timing provision covers their kind of employer (count discretionary "may consider / take a decision" provisions too, and say so in the effect text)
  dgSetRestricted  — their diesel generator use is restricted at this stage
amounts: {} (this document states no rupee figures; do not invent any)`,
  flagLabels: { vehicleBanned: 'Vehicle barred', workStopped: 'Work stopped', schoolHybrid: 'School goes hybrid', wfhApplies: 'WFH provision applies', dgSetRestricted: 'Generator restricted' },
  amountLabels: {},
  moneyUnit: '/day',
  smog: true,
  versionFiles: [
    { id: 'A', label: 'GRAP · 21 Nov 2025', file: 'grap-A.md' },
    { id: 'B', label: 'GRAP · 29 Sep 2026', file: 'grap-B.md' },
  ],
  golden: DELHI_GOLDEN,
  impact: delhiImpact,
};

export const SCENARIOS: ScenarioDef[] = [delhi];

/** Extra scenarios register themselves here (see india-budget.ts). */
export function registerScenario(s: ScenarioDef) {
  if (!SCENARIOS.find((x) => x.id === s.id)) SCENARIOS.push(s);
}
export const scenarioById = (id: string) => SCENARIOS.find((s) => s.id === id);
