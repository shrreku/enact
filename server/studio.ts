import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Persona } from '../shared/types';
import type { CrossCheckEvent, CrossCheckResult, StudioEvent, StudioMeta, StudioMoney, StudioRequest } from '../shared/studio-types';
import { SCENARIOS, registerScenario, scenarioById, type ScenarioDef } from '../shared/scenarios/index';
import { genericImpact } from '../shared/scenarios/generic';
import { callText, LEAD, LIVE_MODEL, WORKER } from './claude';
import { compile, cachedCompileModel, DATA } from './compile';
import { runSandboxed } from './sandbox';

// Scenario Studio: a document nobody prepared in advance becomes a runnable scenario.
// 1. The lead model reads it, decides which facts about a resident its provisions turn on, and writes a population generator.
// 2. That generator runs in a sandbox over the place's residents (names and locations are fixed, the model never places anyone).
// 3. The ordinary compiler turns the document into evaluate(), with every rule quoted from the text and checked.

const STUDIO = path.join(DATA, 'studio');
const CACHE = path.join(DATA, 'cache');
const DOCS = path.join(DATA, 'policies', 'studio');
for (const d of [STUDIO, DOCS]) fs.mkdirSync(d, { recursive: true });

const PROMPT_VERSION = 'st1';
const MAX_CROWD = 6000;
const NO_LAW = `No instrument was in force. Under this version none of the provisions of the other version applies to anyone: every resident is unaffected, every flag is false and every amount is 0.`;

const SYSTEM = `You design a synthetic population for testing a policy document. You read the document, work out which facts about a resident its provisions turn on, and write a generator that produces realistic residents of the stated place carrying exactly those facts. You output only the format requested.`;

const PLACES = {
  delhi: { label: 'Delhi-NCR (Delhi and the adjoining towns Gurugram, Noida, Ghaziabad, Faridabad, Sonipat)', fixed: `group: string      // district of Delhi the resident lives in or next to\n  residesIn: 'Delhi' | 'Gurugram' | 'Noida' | 'Ghaziabad' | 'Faridabad' | 'Sonipat'` },
  india: { label: 'India, residents spread across the states', fixed: `group: string      // state the resident lives in\n  residesIn: string  // the same state name` },
};

function designPrompt(req: StudioRequest): string {
  const single = !req.before?.trim();
  const docs = single
    ? `<document version="B">\n${req.after.trim()}\n</document>\n\nVersion A is the position before this instrument: nothing in force. Version B is the instrument.`
    : `<document version="A">\n${req.before!.trim()}\n</document>\n\n<document version="B">\n${req.after.trim()}\n</document>\n\nThese are two versions of the same instrument: A is the earlier one, B the later.`;
  const place = PLACES[req.place];
  return `${docs}

Place: ${place.label}.

A later step compiles the document into a function that decides what each version does to one resident. Your job is to design the residents it will run on.

Every resident already has these fields. You do not generate them:
  id: string; name: string; locality: string;
  ${place.fixed}

Output exactly these four blocks and nothing else:
<spec>
{"title": "place · short name of the instrument", "blurb": "one sentence on what it does to residents", "versionLabels": {"A": "short label", "B": "short label"}, "flagLabels": {"camelCaseKey": "two to four word label"}, "amountLabels": {"camelCaseKeyINR": "short label"}, "money": {"amount": "one key of amountLabels", "sign": 1, "per": "/month"}}
</spec>
<schema>
interface Persona { ... }   // TypeScript, one comment per field saying exactly what it means; include the fixed fields above
</schema>
<outcome>
flags (set every one, true or false):
  key — exact meaning
amounts (set every one):
  key — exact meaning
status: when each of 'prohibited', 'restricted', 'exempt', 'benefited', 'unaffected' applies under this document
</outcome>
<generator>
function makeResident(r, place) { ... return { age, occupation, archetype, monthlyIncomeINR, ...the fields you designed }; }
</generator>

Rules:
- The schema has age, occupation, archetype (a short category label; 12 to 20 distinct values across the population), monthlyIncomeINR, the fixed fields, and every fact a provision turns on: each threshold, category, date, place and exemption in the text needs a field that decides it. No field the text never reads.
- makeResident(r, place): r() returns a uniform number in [0, 1); place is { locality, group, residesIn }. Plain ES2020, no imports, no Date, no Math.random, never throws. It is called once per resident, thousands of times.
- Make the population realistic for the place: plausible occupations with plausible incomes, and fields that go together in real life generated together. Most residents may well be untouched by the instrument; do not force everyone into its scope.
- Make it a real test: a visible share of residents sits just under and just over every threshold in the text, and each exempt category has members, so that every provision fires for somebody.
- flagLabels: three to six facts the document decides about a resident. amountLabels: only rupee or quantity figures the document's own text fixes; {} if it fixes none.
- "money" names the one amount that is rupees received (sign 1) or paid (sign -1) by the resident, with "per" one of "/month", "/year", "one-time". Use null if the document fixes no such amount.
- <spec> must be valid JSON.`;
}

function block(text: string, tag: string): string | null {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].replace(/^\s*```[a-z]*\n?/i, '').replace(/```\s*$/, '').trim() : null;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Names, localities and coordinates come from the place's existing synthetic residents; only the law-specific facts are model-generated. */
function basePeople(place: 'delhi' | 'india'): { personas: Persona[]; crowd: Persona[]; geo: ScenarioDef['geo']; placeName: string } {
  const base = SCENARIOS.find((s) => !s.dynamic && (place === 'india' ? s.id.includes('india') : !s.id.includes('india')));
  if (!base) throw new Error(`no base population for ${place}`);
  const step = Math.max(1, Math.ceil(base.crowd.length / MAX_CROWD));
  return { personas: base.personas, crowd: base.crowd.filter((_p, i) => i % step === 0), geo: base.geo, placeName: base.place };
}

const POPULATE_DRIVER = `(a, fns) => {
  const make = fns[0];
  if (typeof make !== 'function') throw new Error('makeResident is not a function');
  let s = a.seed >>> 0;
  const r = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const out = new Array(a.places.length);
  let errors = 0, firstError;
  for (let i = 0; i < a.places.length; i++) {
    try { out[i] = make(r, a.places[i]) || {}; }
    catch (e) { errors++; if (!firstError) firstError = String((e && e.message) || e).slice(0, 200); out[i] = {}; }
  }
  return { out, errors, firstError };
}`;

async function populate(code: string, people: Persona[], prefix: string, seed: number): Promise<{ out: Persona[]; errors: number; firstError?: string }> {
  const places = people.map((b) => ({
    locality: b.locality,
    group: b.group,
    residesIn: String((b as Record<string, unknown>).residesIn ?? (b as Record<string, unknown>).state ?? b.group),
  }));
  const res = await runSandboxed<{ out: Record<string, unknown>[]; errors: number; firstError?: string }>([{ code, name: 'makeResident' }], POPULATE_DRIVER, { places, seed: seed >>> 0 });
  const out: Persona[] = people.map((b, i) => {
    const f = res.out[i] ?? {};
    const occupation = typeof f.occupation === 'string' ? f.occupation : 'Resident';
    return {
      ...f,
      id: `${prefix}${i}`, name: b.name, locality: b.locality, group: b.group, residesIn: places[i].residesIn, lon: b.lon, lat: b.lat,
      age: Number.isFinite(Number(f.age)) ? Number(f.age) : 35, occupation, archetype: typeof f.archetype === 'string' ? f.archetype : occupation,
      monthlyIncomeINR: Number.isFinite(Number(f.monthlyIncomeINR)) ? Number(f.monthlyIncomeINR) : 0,
    };
  });
  return { out, errors: res.errors, firstError: res.firstError };
}

interface Saved { id: string; req: StudioRequest; raw: string; model: string; createdAt: string }

async function buildDef(saved: Saved): Promise<{ def: ScenarioDef; errors: number; firstError?: string }> {
  const { raw, req, id } = saved;
  let spec: { title?: string; blurb?: string; versionLabels?: Record<string, string>; flagLabels?: Record<string, string>; amountLabels?: Record<string, string>; money?: StudioMoney | null };
  try { spec = JSON.parse(block(raw, 'spec') ?? ''); } catch (e) { throw new Error(`the model's <spec> block is not valid JSON: ${(e as Error).message}`); }
  const schemaDoc = block(raw, 'schema'), outcomeDoc = block(raw, 'outcome');
  const rawGen = block(raw, 'generator');
  const generatorCode = rawGen
    ? rawGen.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    : null;
  if (!schemaDoc || !outcomeDoc || !generatorCode) throw new Error('the model left out the schema, outcome or generator block');
  const base = basePeople(req.place);
  const named = await populate(generatorCode, base.personas, 's', 20261215);
  const crowd = await populate(generatorCode, base.crowd, 'c', 4242);
  const single = !req.before?.trim();
  const header = (v: string) => `Supplied in Scenario Studio on ${saved.createdAt.slice(0, 10)} as version ${v}. Not checked against an official source by this project.\n---\n`;
  fs.writeFileSync(path.join(DOCS, `${id}-A.md`), header('A') + (single ? NO_LAW : req.before!.trim()));
  fs.writeFileSync(path.join(DOCS, `${id}-B.md`), header('B') + req.after.trim());
  // A fine someone would risk by breaking the law is not money the law moves; those laws are read by status instead.
  const penalty = !!spec.money && /fine|penalt/i.test(`${spec.money.amount} ${spec.amountLabels?.[spec.money.amount] ?? ''}`);
  const money = spec.money && !penalty && spec.amountLabels && spec.money.amount in spec.amountLabels ? { amount: spec.money.amount, sign: (spec.money.sign === -1 ? -1 : 1) as 1 | -1, per: spec.money.per || 'one-time' } : null;
  const studio: StudioMeta = { place: req.place, money, generatorCode, schemaDoc, model: saved.model, singleDocument: single, createdAt: saved.createdAt };
  const def: ScenarioDef = {
    id, title: req.title?.trim() || spec.title || 'Uploaded document', blurb: spec.blurb ?? '',
    provenance: 'Document text supplied by the user. The resident schema and the population generator were written by the model from that text; names and locations are synthetic.',
    place: base.placeName, geo: base.geo, controls: [], personas: named.out, crowd: crowd.out,
    schemaDoc, ctxDoc: 'ctx = {}  // no situational parameters', outcomeDoc,
    flagLabels: spec.flagLabels ?? {}, amountLabels: spec.amountLabels ?? {}, moneyUnit: money ? (money.per.startsWith('/') ? money.per : ` ${money.per}`) : '', smog: false,
    versionFiles: [
      { id: 'A', label: single ? 'Before: nothing in force' : (spec.versionLabels?.A ?? 'Earlier version'), file: `studio/${id}-A.md` },
      { id: 'B', label: spec.versionLabels?.B ?? (single ? 'The document' : 'Later version'), file: `studio/${id}-B.md` },
    ],
    golden: [], impact: genericImpact(money), dynamic: true, studio,
  };
  return { def, errors: named.errors + crowd.errors, firstError: named.firstError ?? crowd.firstError };
}

function install(def: ScenarioDef) {
  const i = SCENARIOS.findIndex((s) => s.id === def.id);
  if (i >= 0) SCENARIOS[i] = def; else registerScenario(def);
}

/** Scenarios built in earlier sessions come back at start-up; their populations regenerate from the saved generator. */
export async function loadSavedStudios(): Promise<void> {
  for (const f of fs.readdirSync(STUDIO).filter((x) => x.endsWith('.json'))) {
    try { install((await buildDef(JSON.parse(fs.readFileSync(path.join(STUDIO, f), 'utf8')) as Saved)).def); } catch (e) { console.warn(`studio scenario ${f} did not load:`, (e as Error).message); }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function handleStudio(body: StudioRequest, emit: (e: StudioEvent) => void): Promise<void> {
  if (body.place !== 'delhi' && body.place !== 'india') throw new Error('place must be delhi or india');
  if (!body.after || body.after.trim().length < 200) throw new Error('paste the document text (at least a few paragraphs)');
  const prompt = designPrompt(body);
  const key = crypto.createHash('sha1').update([PROMPT_VERSION, LEAD, SYSTEM, prompt].join('\u0000')).digest('hex').slice(0, 12);
  const id = `studio-${key}`;
  const file = path.join(STUDIO, `${id}.json`);

  const isSaved = !body.fresh && fs.existsSync(file);
  const savedDesigner = isSaved ? ((JSON.parse(fs.readFileSync(file, 'utf8')) as Saved).model ?? LEAD) : null;
  emit({ type: 'stage', stage: 'design', model: savedDesigner ?? LIVE_MODEL, note: 'reading the document and designing the residents it needs' });
  let saved: Saved;
  if (isSaved) {
    saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Saved;
    emit({ type: 'delta', stage: 'design', text: block(saved.raw, 'generator') ?? '', replay: true }); // saved: loaded whole, not typed out again
    await sleep(400);
  } else {
    const r = await callText({ model: LEAD, system: SYSTEM, user: prompt, maxTokens: 24000, effort: 'medium', fast: true, onDelta: (t) => emit({ type: 'delta', stage: 'design', text: t }) });
    saved = { id, req: { place: body.place, before: body.before, after: body.after, title: body.title }, raw: r.text, model: r.model, createdAt: new Date().toISOString() };
  }

  const built = await buildDef(saved);
  const total = built.def.personas.length + built.def.crowd.length;
  if (built.errors > total * 0.02) throw new Error(`the generator the model wrote failed on ${built.errors} of ${total} residents: ${built.firstError ?? ''}`);
  fs.writeFileSync(file, JSON.stringify(saved, null, 1));
  install(built.def);
  const fixed = new Set(['id', 'name', 'locality', 'group', 'lon', 'lat']);
  emit({ type: 'stage', stage: 'population', note: `ran the generator ${total.toLocaleString('en-IN')} times` });
  emit({ type: 'population', named: built.def.personas.length, crowd: built.def.crowd.length, fields: Object.keys(built.def.personas[0] ?? {}).filter((k) => !fixed.has(k)), sample: built.def.personas.slice(0, 6), generatorErrors: built.errors });

  emit({ type: 'stage', stage: 'compile', model: (body.fresh ? null : cachedCompileModel(built.def, LEAD)) ?? LIVE_MODEL, note: 'compiling the document into code, each rule quoted from the text' });
  const compiled = await compile({ scenario: built.def, fresh: !!body.fresh, onDelta: (t) => emit({ type: 'delta', stage: 'compile', text: t }) });
  const first = Object.values(compiled)[0];
  if (first?.stats.parseError) throw new Error(`the compiled program did not load: ${first.stats.parseError}`);
  emit({ type: 'done', scenarioId: id, title: built.def.title });
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1;

/**
 * A new document has no hand-written test cases. Instead a second model compiles the same text independently and the
 * two programs are run on the same residents; where they disagree, one of them misread a clause.
 */
export async function handleCrossCheck(body: { scenarioId: string; model?: string; fresh?: boolean }, emit: (e: CrossCheckEvent) => void): Promise<void> {
  const s = scenarioById(body.scenarioId);
  if (!s) throw new Error('unknown scenario');
  const other = body.model ?? WORKER;
  emit({ type: 'start', model: other });
  const lead = await compile({ scenario: s });
  const t0 = Date.now();
  const second = await compile({ scenario: s, model: other, fresh: !!body.fresh, onDelta: (t) => emit({ type: 'delta', text: t }) });
  const actualLead = Object.values(lead)[0]?.model ?? LEAD;
  const actualOther = Object.values(second)[0]?.model ?? other;
  const result: CrossCheckResult = { lead: actualLead, other: actualOther, otherMs: Object.values(second)[0]?.stats.ms ?? Date.now() - t0, cached: !!Object.values(second)[0]?.cached, versions: [], disagreements: [] };
  for (const v of s.versionFiles.map((x) => x.id)) {
    const a = lead[v], b = second[v];
    if (!a || !b) continue;
    let n = 0, statusAgree = 0, fullAgree = 0;
    for (const k of Object.keys(a.crowd ?? {})) {
      const ca = a.crowd![k], cb = b.crowd?.[k];
      if (!cb) continue;
      for (let i = 0; i < ca.status.length; i++) {
        n++;
        const st = ca.status[i] === cb.status[i];
        if (st) statusAgree++;
        const fl = Object.keys(ca.flags).every((f) => ca.flags[f][i] === cb.flags[f]?.[i]);
        const am = Object.keys(ca.amounts).every((f) => near(ca.amounts[f][i], cb.amounts[f]?.[i] ?? NaN));
        if (st && fl && am) fullAgree++;
      }
    }
    result.versions.push({ version: v, n, statusAgree, fullAgree });
    for (const k of Object.keys(a.outcomes)) for (const p of s.personas) {
      const oa = a.outcomes[k][p.id], ob = b.outcomes[k]?.[p.id];
      if (!oa || !ob || result.disagreements.length >= 12) continue;
      const fa = JSON.stringify([oa.status, oa.flags, oa.amounts]), fb = JSON.stringify([ob.status, ob.flags, ob.amounts]);
      if (fa !== fb) result.disagreements.push({ personaId: p.id, name: p.name, version: v, lead: oa.effects[0]?.text ?? oa.status, other: ob.effects[0]?.text ?? ob.status });
    }
  }
  emit({ type: 'done', result });
}
