import type { Compiled, CompileEvent, Impact, Outcome, OutcomeStatus, Persona, ScenarioInfo, SwarmEvent, SwarmResult } from '../../shared/types';
import { SCENARIOS, type ScenarioDef } from '../../shared/scenarios/index';
import { createCityScene, type BeaconState, type CityScene, type SceneWard, type WardValue } from './scene';
import { loadGeo, type Geo } from './geo';
import type { OpinionEvent, OpinionModel } from '../../shared/opinion-types';
import type { CrossCheckEvent, CrossCheckResult, StudioEvent, StudioRequest } from '../../shared/studio-types';
import { genericImpact } from '../../shared/scenarios/generic';
import { runExecution, runOpinionExecution } from './exec';

// Optional scenarios register themselves on import.
import.meta.glob('../../shared/scenarios/*.ts', { eager: true });

type View = 'A' | 'B' | 'C' | 'delta' | 'opinion';
type Tab = 'resident' | 'rules' | 'swarm' | 'gap' | 'flips';
interface WorkerState { state: 'wait' | 'run' | 'done' | 'err'; n: number; ms?: number }

const S = {
  scenarios: [] as ScenarioInfo[],
  models: { lead: '', worker: '', live: '', baselines: [] as string[] },
  noLive: false,
  loadingScenario: false,
  cachedCrossModels: [] as string[],
  info: null as ScenarioInfo | null,
  def: null as ScenarioDef | null,
  geo: null as Geo | null,
  scene: null as CityScene | null,
  compiled: {} as Record<string, Compiled>, // by version id, lead model
  baseline: {} as Record<string, Record<string, Compiled>>, // model -> version id
  view: 'B' as View,
  ctx: {} as Record<string, string | number>,
  selected: null as string | null,
  tab: null as Tab | null,
  kernel: [] as { idx: Uint16Array; w: Float32Array; sum: number }[],
  bubbles: [] as { lon: number; lat: number; el: HTMLElement; until: number }[],
  focusRule: null as string | null,
  showCode: false,
  busy: { compile: false, swarm: false, gap: false, patch: false, opinion: false, cross: false, studio: false },
  revealed: null as Uint8Array | null, // crowd members the running program has reached so far; null = everyone
  execRun: null as { cancel(): void } | null,
  opinion: null as OpinionModel | null, // behaviour model the lead wrote from the interviews, run on the whole crowd
  cross: null as CrossCheckResult | null, // a second model's independent compile, compared resident by resident
  swarm: { workers: {} as Record<string, WorkerState>, groups: {} as Record<string, string[]>, lead: 'wait' as 'wait' | 'run' | 'done', leadModel: '', workerModel: '', result: null as SwarmResult | null, reactions: {} as SwarmResult['reactions'] },
  gapModel: null as string | null,
  showGap: false,
  amendment: '',
  cLabel: 'B + amendment', // what the third version is: an amendment to B, or a whole document the user supplied
  speaking: -1,
  consoleTitle: '',
  consoleT0: 0,
  consoleT1: 0,
  consoleReplay: false,
  order: new Float32Array(0),
  consoleText: '',
};

const $ = (id: string) => document.getElementById(id)!;
const esc = (t: unknown) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const inr = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
/** Compact rupees for headline numbers: ₹8.4L, ₹1.2Cr. */
const inrK = (n: number) => { const a = Math.abs(n); const t = a >= 1e7 ? `${(a / 1e7).toFixed(2)}Cr` : a >= 1e5 ? `${(a / 1e5).toFixed(1)}L` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}K` : `${Math.round(a)}`; return `${n < 0 ? '−' : n > 0 ? '+' : ''}₹${t}`; };
const STATUS_COLOR: Record<string, string> = { prohibited: '#ff4d5e', restricted: '#ffa62b', exempt: '#38bdf8', benefited: '#34d399', unaffected: '#94a0b4' };
const short = (m: string) => {
  if (!m) return '';
  if (/^gpt-/i.test(m)) {
    return m.replace(/^gpt-/i, 'GPT-').replace(/-([a-z]+)$/i, (_, w: string) => ` ${w[0].toUpperCase()}${w.slice(1)}`);
  }
  return m.replace('claude-', '').replace(/-(\d)-(\d)/, ' $1.$2').replace(/^\w/, (c) => c.toUpperCase());
};

async function postSSE<T>(url: string, body: unknown, on: (e: T) => void) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (chunk.startsWith('data: ')) on(JSON.parse(chunk.slice(6)) as T);
    }
  }
}

// ───────── derived state ─────────

function ctxKey(): string {
  return S.info!.controls.map((c) => `${c.key}=${S.ctx[c.key] ?? c.default}`).join('&') || 'default';
}
function outcomeOf(c: Compiled | undefined, id: string): Outcome | undefined {
  return c?.outcomes[ctxKey()]?.[id];
}
function impactOf(p: Persona, o: Outcome | undefined): Impact | undefined {
  return o ? S.def!.impact(p, o) : undefined;
}
const differs = (a?: Outcome, b?: Outcome) => !!a && !!b && (a.status !== b.status || JSON.stringify(a.flags) !== JSON.stringify(b.flags) || JSON.stringify(a.amounts) !== JSON.stringify(b.amounts));
/** The two versions being compared: the official before/after, or after vs after + amendment. */
function versionPair(): [string, string] {
  return S.compiled.C && S.view === 'C' ? ['B', 'C'] : ['A', 'B'];
}
const isDelta = () => S.view === 'delta' || S.view === 'C';
const hidden = (i: number) => !!S.revealed && !S.revealed[i];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function currentVersion(): string {
  return S.view === 'delta' || S.view === 'opinion' ? 'B' : S.view;
}

const STATUS_OF: Record<string, OutcomeStatus> = { u: 'unaffected', r: 'restricted', p: 'prohibited', e: 'exempt', b: 'benefited' };
/** Rebuilds one crowd member's outcome from the compact arrays the server sends. */
function crowdOutcome(c: Compiled | undefined, i: number): Outcome | undefined {
  const co = c?.crowd?.[ctxKey()];
  if (!co) return undefined;
  const flags: Record<string, boolean> = {};
  for (const f in co.flags) flags[f] = co.flags[f][i] === '1';
  const amounts: Record<string, number> = {};
  for (const f in co.amounts) amounts[f] = co.amounts[f][i];
  return { status: STATUS_OF[co.status[i]] ?? 'unaffected', flags, amounts, effects: [] };
}

interface Row { o?: Outcome; im?: Impact; changed: boolean; worse: boolean; dPain: number }
/** Outcome of every crowd member (or named resident) under the current view, plus how it differs from version A. */
function rows(people: Persona[], get: (c: Compiled | undefined, p: Persona, i: number) => Outcome | undefined, cur = currentVersion(), base = S.view === 'C' ? 'B' : 'A'): Row[] {
  const c = S.compiled[cur], a = S.compiled[base];
  return people.map((p, i) => {
    const o = get(c, p, i), oa = get(a, p, i);
    const im = impactOf(p, o), ia = impactOf(p, oa);
    const changed = differs(oa, o);
    const dPain = im && ia ? im.pain - ia.pain : 0;
    const worse = changed && !!im && !!ia && (dPain > 1e-6 || im.moneyINR < ia.moneyINR || (dPain === 0 && im.moneyINR === ia.moneyINR && o!.status !== 'unaffected' && oa!.status === 'unaffected'));
    return { o, im, changed, worse, dPain };
  });
}
const crowdRows = () => rows(S.def!.crowd, (c, _p, i) => crowdOutcome(c, i));
const panelRows = () => rows(S.info!.personas, (c, p) => outcomeOf(c, p.id));

function stats() {
  const crowd = S.def!.crowd;
  const rs = crowdRows();
  const ra = S.view === 'delta' || currentVersion() !== 'A' ? rows(crowd, () => undefined) : [];
  void ra;
  let affected = 0, barred = 0, stopped = 0, money = 0, em = 0, emW = 0, worse = 0, better = 0, moneyA = 0, zero = 0;
  const flagN: Record<string, number> = {};
  const a = S.compiled[S.view === 'C' ? 'B' : 'A'];
  rs.forEach((r, i) => {
    if (!r.o || !r.im) return;
    if (hidden(i)) return;
    if (r.o.status !== 'unaffected') affected++;
    for (const f in r.o.flags) if (r.o.flags[f]) flagN[f] = (flagN[f] ?? 0) + 1;
    if (r.o.flags.vehicleBanned) barred++;
    if (r.o.flags.workStopped) stopped++;
    if (r.o.flags.zeroTax) zero++;
    money += r.im.moneyINR; em += r.im.emissions; emW += r.im.emissionsWeight;
    const ia = impactOf(crowd[i], crowdOutcome(a, i));
    if (ia) moneyA += ia.moneyINR;
    if (r.changed) { if (r.worse) worse++; else better++; }
  });
  return { n: crowd.length, flagN, affected, barred, stopped, zero, money, emIndex: emW ? em / emW : 1, worse, better, moneyDelta: money - moneyA };
}

function gapSet(): Set<string> {
  const out = new Set<string>();
  if (!S.showGap || !S.gapModel) return out;
  const v = currentVersion() === 'C' ? 'B' : currentVersion();
  const base = S.baseline[S.gapModel]?.[v];
  const lead = S.compiled[v];
  if (!base || !lead) return out;
  for (const p of S.info!.personas) if (differs(outcomeOf(base, p.id), outcomeOf(lead, p.id))) out.add(p.id);
  return out;
}

const DIM = '#94a0b4';
const PENDING = '#dfe4ec'; // not reached by the running program yet
const OP_COLOR: Record<string, string> = { s: '#34d399', m: '#f5b83d', o: '#ff4d5e' };
function paintScene() {
  const sc = S.scene;
  if (!sc || !S.info || !S.geo || !S.def) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const scx = sc as any;
  const delta = isDelta();
  const gaps = gapSet();

  // named residents (clickable)
  const beacons: Record<string, BeaconState> = {};
  const pr = panelRows();
  const rare = pr.filter((r) => r.changed).length < pr.length * 0.2;
  pr.forEach((r, i) => {
    const p = S.info!.personas[i];
    let b: BeaconState;
    if (!r.o || !r.im) b = { color: '#94a0b4', intensity: 0.2 };
    else if (delta) b = r.changed ? { color: r.worse ? '#ff4d5e' : '#34d399', intensity: rare ? 1 : 0.5, pulse: rare } : { color: '#94a0b4', intensity: 0.15 };
    else b = { color: STATUS_COLOR[r.o.status] ?? '#64748b', intensity: r.o.status === 'unaffected' ? 0.22 : 0.55 + r.im.pain * 0.45, pulse: r.o.status === 'prohibited' };
    if (S.view === 'opinion' && S.opinion?.named[p.id]) { const st = S.opinion.named[p.id].predicted; b = { color: OP_COLOR[st[0]], intensity: 0.7 }; }
    if (gaps.has(p.id)) b = { ...b, intensity: Math.max(0.8, b.intensity), ring: '#0f766e' };
    beacons[p.id] = b;
  });
  sc.setBeaconStates(beacons, 700);

  // the crowd: colour by outcome, and it drives ward height
  const cr = crowdRows();
  const op = S.view === 'opinion' && S.opinion ? S.opinion.crowd : null;
  const colors = op
    ? cr.map((_r, i) => (hidden(i) ? PENDING : OP_COLOR[op.stance[i]] ?? DIM))
    : cr.map((r, i) => !r.o ? DIM : hidden(i) ? PENDING : delta ? (r.changed ? (r.worse ? '#ff4d5e' : '#34d399') : DIM) : r.o.status === 'unaffected' ? DIM : STATUS_COLOR[r.o.status]);
  scx.setCrowdColors?.(colors, S.revealed ? 260 : 700);
  const val = op
    ? cr.map((_r, i) => (hidden(i) ? 0 : op.stance[i] === 'o' ? 1 : op.stance[i] === 's' ? -1 : 0))
    : cr.map((r, i) => !r.im || hidden(i) ? 0 : delta ? (r.changed ? (r.worse ? 1 : -1) : 0) : r.im.pain);
  const raw = S.geo.wards.map((_w, wi) => {
    const k = S.kernel[wi];
    if (!k || k.sum <= 0.05) return 0;
    let acc = 0;
    for (let j = 0; j < k.idx.length; j++) acc += k.w[j] * val[k.idx[j]];
    return acc / k.sum;
  });
  // delta view is relative: the ward with the largest share of changed residents is the tallest
  const rel = delta || !!op;
  const peak = rel ? Math.max(0.02, ...raw.map(Math.abs)) : 1 / 1.5;
  // when nearly every ward changes by a similar share (a nationwide tax cut), keep the blocks low instead of one tall slab
  const sorted = raw.map(Math.abs).sort((x, y) => x - y);
  const flat = rel && sorted[Math.floor(sorted.length / 2)] / peak > 0.5;
  const wards: Record<string, WardValue> = {};
  S.geo.wards.forEach((w, wi) => {
    const h = Math.max(-1, Math.min(1, raw[wi] / peak));
    const t = Math.abs(h);
    const hs = op ? 0.16 : rel ? (flat ? 0.3 : 0.8) : 0.5, cs = op ? 0.45 : rel ? 0.8 : 0.62;
    wards[w.id] = { height: 0.03 + t * hs, color: h >= 0 ? mix('#eef1f6', '#ff4d5e', Math.min(1, t * cs)) : mix('#eef1f6', '#2fbf8a', Math.min(1, t * cs)) };
  });
  sc.setWardValues(wards, 900);
  const c = S.compiled[currentVersion()];
  sc.setSmog(S.info.smog ? (c ? 0.05 + 0.6 * stats().emIndex : 0.4) : 0.04, 1200);
  sc.setSelected(S.selected);
}

function mix(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) + (((pb >> s) & 255) - ((pa >> s) & 255)) * t);
  return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`;
}

// ───────── rendering ─────────

function render() {
  renderTL(); renderTR(); renderDock(); renderDrawer(); renderConsole();
}

const verLabel = (id: string) => id === 'C' ? S.cLabel : S.info!.versions.find((v) => v.id === id)?.label ?? id;

function renderTL() {
  if (!S.info) return;
  const info = S.info;
  const ready = !!S.compiled.B;
  const vb = (v: View, l: string, tip: string) => `<button data-view="${v}" title="${esc(tip)}" class="${S.view === v && ready ? 'on' : ''}" ${ready ? '' : 'disabled'}>${l}</button>`;
  const who = S.view === 'C' ? 'with the amendment' : 'after the change';
  $('tl').innerHTML = `<div class="glass tlc">
    <div class="row"><div class="brand">Enact</div><div class="row" style="gap:6px"><label class="pick"><select id="scn">${S.scenarios.map((s) => `<option value="${s.id}" ${s.id === info.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></label><button id="resetcam" class="iconbtn" title="Reset 3D camera view" aria-label="Reset camera">⟲</button></div></div>
    <p class="why">Change a law. See who it hits, what they say, and how they will get around it, <b>before it is passed</b>.</p>
    <div class="seg2">${vb('A', 'Before', verLabel('A'))}${vb('B', 'After', verLabel('B'))}${vb('delta', 'What changed', 'Residents whose legal outcome differs between the two versions')}${S.compiled.C ? vb('C', S.cLabel === 'Your document' ? 'Your document' : 'Amended', 'The third version, compared with After') : ''}${S.opinion ? vb('opinion', 'Opinion', 'Predicted stance of every resident, from the behaviour model fitted on the interviews') : ''}</div>
    ${info.controls.map((c) => `<div class="seg2"><span class="cap">${esc(c.label.replace(/ in force$/i, ''))}</span>${c.options.map((o) => `<button data-ctl="${c.key}" data-val="${esc(o.value)}" class="${String(S.ctx[c.key] ?? c.default) === String(o.value) ? 'on' : ''}">${esc(o.label)}</button>`).join('')}</div>`).join('')}
    <div class="legend">${!ready ? `<span><i style="background:#94a0b4"></i>${S.def?.crowd.length.toLocaleString()} synthetic residents, waiting for the law to be run on them</span>`
      : S.view === 'opinion' ? `<span><i style="background:#34d399"></i>would support</span><span><i style="background:#f5b83d"></i>mixed</span><span><i style="background:#ff4d5e"></i>would oppose</span><span class="mute">predicted, not asked</span>`
      : isDelta() ? `<span><i style="background:#ff4d5e"></i>worse off ${who}</span><span><i style="background:#34d399"></i>better off</span><span><i style="background:#94a0b4"></i>no change</span>`
      : Object.entries(STATUS_COLOR).filter(([k]) => info.smog || info.studio || k !== 'exempt').map(([k, c]) => `<span><i style="background:${c}"></i>${k}</span>`).join('')}${S.showGap ? `<span><i style="background:transparent;box-shadow:0 0 0 2px #0f766e inset"></i>older model differs</span>` : ''}</div></div>`;
  ($('scn') as HTMLSelectElement).onchange = (e) => void loadScenario((e.target as HTMLSelectElement).value);
  $('resetcam').onclick = () => { S.scene?.resetCamera(900); };
  $('tl').querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => (b.onclick = () => { S.view = b.dataset.view as View; paintScene(); render(); }));
  $('tl').querySelectorAll<HTMLButtonElement>('[data-ctl]').forEach((b) => (b.onclick = () => { const raw = b.dataset.val!; S.ctx[b.dataset.ctl!] = isNaN(Number(raw)) ? raw : Number(raw); paintScene(); render(); }));
}

function renderTR() {
  if (!S.info || !S.def) return;
  const info = S.info;
  const cs = Object.values(S.compiled);
  const st = stats();
  const kpi = (v: string, l: string, cls = '') => `<div class="kpi"><b class="${cls}">${v}</b><small>${l}</small></div>`;
  let checks = `<span class="mute">${S.busy.compile ? `${esc(short(S.models.lead))} is reading the documents…` : 'Press Run: the law has not been compiled yet'}</span>`;
  if (cs.length) {
    const c0 = cs[0];
    const rules = new Set(cs.flatMap((c) => c.rules.map((r) => r.id)));
    const qv = new Set(cs.flatMap((c) => c.rules.filter((r) => r.quoteVerified).map((r) => r.id)));
    const gp = cs.reduce((s, c) => s + (c.golden?.passed ?? 0), 0), gt = cs.reduce((s, c) => s + (c.golden?.total ?? 0), 0);
    const errs = cs.reduce((s, c) => s + c.stats.runtimeErrors, 0);
    checks = `<span class="${qv.size === rules.size ? 'ok' : 'warn'}">${qv.size === rules.size ? '✓' : '!'} ${qv.size}/${rules.size} quotes found in source</span>${gt ? `<span class="${gp === gt ? 'ok' : 'bad'}">${gp === gt ? '✓' : '✗'} ${gp}/${gt} test cases</span>` : ''}<span class="${errs ? 'bad' : 'mute'}">${errs} runtime errors</span><span class="mute">${c0.cached ? 'saved run' : 'live'} · ${(c0.stats.ms / 1000).toFixed(0)}s</span>`;
  }
  const delta = isDelta();
  const unit = esc(info.moneyUnit);
  let oc = S.opinion?.crowd.counts;
  if (S.view === 'opinion' && S.opinion && S.revealed) {
    const rev = { support: 0, mixed: 0, oppose: 0, wontComply: 0 };
    const stStr = S.opinion.crowd.stance, cpStr = S.opinion.crowd.comply;
    for (let i = 0; i < stStr.length; i++) {
      if (!S.revealed[i]) continue;
      if (stStr[i] === 's') rev.support++; else if (stStr[i] === 'o') rev.oppose++; else rev.mixed++;
      if (cpStr[i] === '0') rev.wontComply++;
    }
    oc = rev;
  }
  const top = Object.entries(st.flagN).sort((x, y) => y[1] - x[1]).slice(0, 2);
  const k = S.view === 'opinion' && oc
    ? kpi(oc.support.toLocaleString(), 'would support', 'ok') + kpi(oc.mixed.toLocaleString(), 'mixed') + kpi(oc.oppose.toLocaleString(), 'would oppose', 'bad') + kpi(oc.wontComply.toLocaleString(), 'would not comply', oc.wontComply ? 'warn' : '')
    : delta
    ? kpi(st.worse.toLocaleString(), `worse off ${S.view === 'C' ? 'with amendment' : 'under B'}`, st.worse ? 'bad' : '') + kpi(st.better.toLocaleString(), `better off ${S.view === 'C' ? 'with amendment' : 'under B'}`, st.better ? 'ok' : '') + kpi(inrK(st.moneyDelta), `income ${unit}`, st.moneyDelta < 0 ? 'bad' : st.moneyDelta > 0 ? 'ok' : '')
    : info.studio
      ? kpi(st.affected.toLocaleString(), 'affected', st.affected ? 'warn' : '') + top.map(([f, n]) => kpi(n.toLocaleString(), esc((info.flagLabels[f] ?? f).toLowerCase()))).join('') + (info.studio.money ? kpi(inrK(st.money), unit, st.money < 0 ? 'bad' : st.money > 0 ? 'ok' : '') : '')
    : info.smog
      ? kpi(st.barred.toLocaleString(), 'vehicles barred', st.barred ? 'bad' : '') + kpi(st.stopped.toLocaleString(), 'livelihoods stopped', st.stopped ? 'warn' : '') + kpi(inrK(st.money), `income ${unit}`, st.money < 0 ? 'bad' : '')
      : kpi(st.zero.toLocaleString(), 'pay no income tax', 'ok') + kpi(inrK(st.money), `tax ${unit}`, '');
  const placeTitle = info.place === 'Delhi' ? 'Delhi-NCR' : info.place;
  const popWord = info.id === 'india-budget' ? 'taxpayers' : 'residents';
  $('tr').innerHTML = `
    <div class="glass info">
      <div class="h">${esc(placeTitle)} · ${st.n.toLocaleString()} ${popWord} <span>${info.personas.length} you can talk to</span></div>
      <div class="sub">${esc(info.versions.map((v) => v.label).join('  →  '))}</div>
      <div class="checks">${checks}</div>
    </div>
    ${cs.length ? `<div class="glass kpis">${k}${info.smog && S.view !== 'opinion' ? kpi(`${Math.round(st.emIndex * 100)}%`, 'polluting activity') : ''}</div>` : ''}`;
}

const SUGGEST: Record<string, string[]> = {
  'delhi-grap': [
    'BS-IV diesel goods vehicles carrying notified essential commodities may enter Delhi at Stage III and Stage IV with a pre-registered e-pass.',
    'From Stage II, no diesel car of any emission norm may ply in Delhi.',
  ],
  'india-budget': [
    'In the new regime no income tax is payable up to a total income of Rs 15,00,000, with marginal relief above it.',
    'The standard deduction for salaried taxpayers in the new regime is Rs 1,00,000.',
  ],
};

function renderDock() {
  if (!S.info) return;
  const ready = !!(S.compiled.A && S.compiled.B);
  const [va, vb] = versionPair();
  const flips = ready ? S.info.personas.filter((p) => differs(outcomeOf(S.compiled[va], p.id), outcomeOf(S.compiled[vb], p.id))).length : 0;
  const step = (t: Tab, n: number, label: string, state: 'idle' | 'run' | 'done', extra = '') => `<button data-dock="${t}" class="step ${state} ${S.tab === t ? 'on' : ''}"><em>${state === 'done' ? '✓' : n}</em>${label}${extra}</button>`;
  const anyBusy = S.loadingScenario || S.busy.compile || S.busy.swarm || S.busy.patch || S.busy.studio || S.busy.opinion;
  const hadFocus = document.activeElement?.id === 'ask';
  const val = (document.getElementById('ask') as HTMLInputElement | null)?.value ?? '';
  $('dock').innerHTML = `
    ${!ready || !S.swarm.result ? `<button id="runall" class="cta" ${anyBusy ? 'disabled' : ''}>${S.loadingScenario ? 'Loading map…' : anyBusy ? 'Running…' : ready ? '▶ Ask the residents' : '▶ Run the simulation'}</button>` : ''}
    ${step('rules', 1, 'Law → code', S.busy.compile || S.busy.patch ? 'run' : ready ? 'done' : 'idle')}
    ${step('flips', 2, 'Impact', ready ? 'done' : 'idle', flips ? `<i>${flips}</i>` : '')}
    ${step('swarm', 3, 'Residents react', S.busy.swarm || S.busy.opinion ? 'run' : S.swarm.result ? 'done' : 'idle')}
    ${step('gap', 4, 'Other models', Object.keys(S.baseline).length || S.cross ? 'done' : 'idle')}
    <label class="ask"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg><input id="ask" list="sugg" placeholder="${S.busy.patch ? 'compiling your change…' : 'Propose a law change in plain words…'}" ${!ready || S.busy.patch ? 'disabled' : ''} /><datalist id="sugg">${(SUGGEST[S.info.id] ?? []).map((t) => `<option value="${esc(t)}"></option>`).join('')}</datalist><button type="button" id="askgo" class="go" title="Compile this change as version C" ${!ready || S.busy.patch ? 'disabled' : ''}>↵</button></label>
    <button id="adddoc" title="Bring your own document: another version of this law, or a different law altogether" ${anyBusy ? 'disabled' : ''}>＋ Document</button>
    <button id="recompile" title="Call ${esc(short(S.models.live || S.models.lead))} live instead of replaying the saved run" ${anyBusy ? 'disabled' : ''}>↻ live</button>`;
  const ask = $('ask') as HTMLInputElement;
  ask.value = val;
  if (hadFocus) ask.focus();
  const submitAsk = () => { if (ask.value.trim()) { S.amendment = ask.value.trim(); ask.value = ''; void runPatch(); } };
  ask.onkeydown = (e) => { if (e.key === 'Enter') submitAsk(); };
  $('askgo').onclick = (e) => { e.preventDefault(); submitAsk(); };
  $('dock').querySelectorAll<HTMLButtonElement>('[data-dock]').forEach((el) => (el.onclick = () => {
    const t = el.dataset.dock as Tab;
    if (t === 'swarm' && !S.swarm.result && !S.busy.swarm && ready) { void runSwarm(false); return; }
    S.tab = S.tab === t ? null : t;
    if (t === 'flips') { S.selected = null; if (S.view !== 'C' && ready) S.view = 'delta'; paintScene(); }
    render();
  }));
  const ra = document.getElementById('runall');
  if (ra) ra.onclick = () => void runAll();
  $('recompile').onclick = () => void compileBoth(true);
  $('adddoc').onclick = () => openDoc();
}

function outcomeBox(title: string, p: Persona, o?: Outcome): string {
  if (!o) return `<div><h4>${esc(title)}</h4><span class="mute">not compiled</span></div>`;
  const im = S.def!.impact(p, o);
  const flags = Object.entries(o.flags).filter(([, v]) => v).map(([k]) => `<span class="chip">${esc(S.info!.flagLabels[k] ?? k)}</span>`).join('');
  const amounts = Object.entries(o.amounts).map(([k, v]) => `<div class="eff">${esc(S.info!.amountLabels[k] ?? k)}: <b class="money">₹${Math.round(v).toLocaleString('en-IN')}</b></div>`).join('');
  return `<div><h4>${esc(title)}</h4><span class="badge ${o.status}">${o.status}</span>
    <div class="chips" style="margin:6px 0 0">${flags}</div>${amounts}
    ${im.moneyINR ? `<div class="eff money ${im.moneyINR < 0 ? 'bad' : 'ok'}">${inr(im.moneyINR)} ${esc(S.info!.moneyUnit)}</div>` : ''}
    ${im.commuteDeltaMin ? `<div class="eff warn">+${im.commuteDeltaMin} min commute</div>` : ''}
    ${o.effects.map((e) => `<div class="eff"><button class="rid" data-rule="${esc(e.ruleId)}" data-ver="${esc(title[0])}">${esc(e.ruleId)}</button>${esc(e.text)}</div>`).join('')}
    ${o.error ? `<div class="eff bad">runtime error: ${esc(o.error)}</div>` : ''}</div>`;
}

/** 'vehicle.bsNorm' → 'vehicle bs norm' */
const human = (k: string) => k.replace(/INR$/, '').replace(/\./g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
const initials = (n: string) => n.split(' ').map((w) => w[0]).slice(0, 2).join('');

function profileFacts(p: Persona): [string, string][] {
  const skip = new Set(['id', 'name', 'lon', 'lat', 'occupation', 'archetype', 'locality', 'group', 'age']);
  const out: [string, string][] = [];
  const walk = (o: Record<string, unknown>, pre: string) => {
    for (const [k, v] of Object.entries(o)) {
      if (!pre && skip.has(k)) continue;
      if (v && typeof v === 'object') walk(v as Record<string, unknown>, `${pre}${k}.`);
      else if (v === false || v === null || v === 'none' || v === 'NA' || v === 0) continue;
      else out.push([human(pre + k), v === true ? 'yes' : typeof v === 'number' && v > 9999 ? '₹' + v.toLocaleString('en-IN') : String(v).replace(/_/g, ' ')]);
    }
  };
  walk(p as unknown as Record<string, unknown>, '');
  return out;
}

const normT = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Before/after for one resident: what is new, what went away, and (collapsed) what stayed the same. */
function compareBlock(p: Persona, va: string, vb: string): string {
  const oa = outcomeOf(S.compiled[va], p.id), ob = outcomeOf(S.compiled[vb], p.id);
  if (!oa || !ob) return `<div class="cmp">${outcomeBox(`${va} · before`, p, oa)}${outcomeBox(`${vb} · after`, p, ob)}</div>`;
  const ta = new Set(oa.effects.map((e) => normT(e.text))), tb = new Set(ob.effects.map((e) => normT(e.text)));
  const added = ob.effects.filter((e) => !ta.has(normT(e.text))), gone = oa.effects.filter((e) => !tb.has(normT(e.text))), same = ob.effects.filter((e) => ta.has(normT(e.text)));
  const fl = S.info!.flagLabels, al = S.info!.amountLabels;
  const flagsNew = Object.keys(ob.flags).filter((k) => ob.flags[k] && !oa.flags[k]), flagsGone = Object.keys(oa.flags).filter((k) => oa.flags[k] && !ob.flags[k]);
  const amts = Object.keys(ob.amounts).filter((k) => oa.amounts[k] !== undefined && oa.amounts[k] !== ob.amounts[k]);
  const ia = S.def!.impact(p, oa), ib = S.def!.impact(p, ob);
  const changed = differs(oa, ob) || added.length > 0 || gone.length > 0;
  const eff = (e: { ruleId: string; text: string }, v: string) => `<div class="eff"><button class="rid" data-rule="${esc(e.ruleId)}" data-ver="${v}">${esc(e.ruleId)}</button>${esc(e.text)}</div>`;
  const rupee = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
  return `<div class="diff ${changed ? 'changed' : ''}">
    <div class="diffhd">${oa.status !== ob.status ? `<span class="badge ${oa.status}">${oa.status}</span><span class="arrow">→</span><span class="badge ${ob.status}">${ob.status}</span>` : `<span class="badge ${ob.status}">${ob.status}</span><span class="mute">${changed ? 'in both versions, but the details change' : 'same outcome in both versions'}</span>`}
      ${ia.moneyINR !== ib.moneyINR ? `<b class="money ${ib.moneyINR < ia.moneyINR ? 'bad' : 'ok'}" style="margin-left:auto">${inr(ib.moneyINR - ia.moneyINR)} ${esc(S.info!.moneyUnit)}</b>` : ''}</div>
    ${flagsNew.length || flagsGone.length ? `<div class="chips" style="margin:10px 0 0">${flagsNew.map((k) => `<span class="chip new">+ ${esc(fl[k] ?? k)}</span>`).join('')}${flagsGone.map((k) => `<span class="chip gone">${esc(fl[k] ?? k)}</span>`).join('')}</div>` : ''}
    ${amts.map((k) => `<div class="eff">${esc(al[k] ?? k)}: <span class="mute money">${rupee(oa.amounts[k])}</span> → <b class="money ${ob.amounts[k] < oa.amounts[k] ? 'ok' : 'bad'}">${rupee(ob.amounts[k])}</b></div>`).join('')}
    ${added.length ? `<div class="dsec new">New in ${vb}</div>${added.map((e) => eff(e, vb)).join('')}` : ''}
    ${gone.length ? `<div class="dsec gone">No longer applies (was in ${va})</div><div class="was">${gone.map((e) => eff(e, va)).join('')}</div>` : ''}
    ${same.length ? `<details><summary>${same.length} rule${same.length === 1 ? '' : 's'} apply the same way in both versions</summary>${same.map((e) => eff(e, vb)).join('')}</details>` : ''}
    ${ob.error || oa.error ? `<div class="eff bad">runtime error: ${esc(ob.error ?? oa.error)}</div>` : ''}</div>`;
}

function tabResident(): string {
  const p = S.info!.personas.find((x) => x.id === S.selected);
  if (!p) return tabImpact();
  const [va, vb] = versionPair();
  const r = S.swarm.reactions[p.id];
  const base = S.gapModel ? S.baseline[S.gapModel]?.[vb === 'C' ? 'B' : vb] : undefined;
  const bo = outcomeOf(base, p.id);
  const lo = outcomeOf(S.compiled[vb === 'C' ? 'B' : vb], p.id);
  const facts = profileFacts(p);
  const fact = ([k, v]: [string, string]) => `<div><i>${esc(k)}</i><b>${esc(v)}</b></div>`;
  return `<div class="who"><span class="avatar">${esc(initials(p.name))}</span><div><h2>${esc(p.name)}, ${p.age}</h2><p>${esc(p.occupation)} · ${esc(p.locality)}</p></div></div>
    <h3 class="sec" style="margin-top:6px">What the change does to them</h3>
    ${compareBlock(p, va, vb)}
    ${r ? `<h3 class="sec">What they say · role-played by ${esc(short(S.models.worker))}</h3><div class="quote">“${esc(r.quote)}”</div><div class="chips"><span class="chip">${r.stance}</span><span class="chip">${r.willComply ? 'will comply' : 'will not comply'}</span>${r.workaround ? `<span class="chip">${r.workaroundType}</span>` : ''}</div>${r.workaround ? `<div class="eff"><b>Workaround:</b> ${esc(r.workaround)}</div>` : ''}` : ''}
    ${bo && lo && differs(bo, lo) ? `<div class="case" style="margin-top:10px"><b>${esc(short(S.gapModel!))} compiled this differently:</b> ${esc(bo.status)}${Object.entries(bo.flags).filter(([, v]) => v).map(([k]) => ` · ${esc(S.info!.flagLabels[k] ?? k)}`).join('')}${bo.effects.map((e) => `<div class="eff">${esc(e.text)}</div>`).join('')}</div>` : ''}
    <h3 class="sec">The facts the law is run on · synthetic</h3>
    <div class="facts">${facts.slice(0, 8).map(fact).join('')}</div>
    ${facts.length > 8 ? `<details class="morefacts"><summary>${facts.length - 8} more</summary><div class="facts">${facts.slice(8).map(fact).join('')}</div></details>` : ''}`;
}

function barList(title: string, items: { label: string; n: number; of: number }[], cls = ''): string {
  if (!items.length) return '';
  return `<h3 class="sec">${title}</h3>` + items.map((x) => `<div class="bar ${cls}"><span title="${esc(x.label)}">${esc(x.label)}</span><div><i style="width:${Math.max(3, (x.n / x.of) * 100)}%"></i></div><b>${x.n}<small> of ${x.of}</small></b></div>`).join('');
}

function beforeAfter(va: string, vb: string): string {
  const crowd = S.def!.crowd, info = S.info!, a = S.compiled[va], b = S.compiled[vb];
  const oa = crowd.map((_p, i) => crowdOutcome(a, i)), ob = crowd.map((_p, i) => crowdOutcome(b, i));
  const row = (label: string, x: string, y: string, d: number, goodDown: boolean) => `<tr><td>${esc(label)}</td><td>${x}</td><td><b>${y}</b></td><td class="${d === 0 ? 'mute' : (d < 0) === goodDown ? 'ok' : 'bad'}">${d === 0 ? 'no change' : d > 0 ? '▲' : '▼'}</td></tr>`;
  const out: string[] = [];
  for (const [k, label] of Object.entries(info.flagLabels)) {
    const x = oa.filter((o) => o?.flags[k]).length, y = ob.filter((o) => o?.flags[k]).length;
    if (x || y) out.push(row(label, x.toLocaleString(), y.toLocaleString(), y - x, !/no income tax|rebate/i.test(label)));
  }
  for (const [k, label] of Object.entries(info.amountLabels)) {
    const sum = (os: (Outcome | undefined)[]) => os.reduce((s, o) => s + (o?.amounts[k] ?? 0), 0);
    const x = sum(oa) / crowd.length, y = sum(ob) / crowd.length;
    out.push(row(`${label}, average`, `₹${Math.round(x).toLocaleString('en-IN')}`, `₹${Math.round(y).toLocaleString('en-IN')}`, Math.round(y - x), true));
  }
  return out.length ? `<table class="score ba"><tr><th></th><th>${esc(va === 'A' ? 'Before' : 'After')}</th><th>${esc(vb === 'B' ? 'After' : S.cLabel)}</th><th></th></tr>${out.join('')}</table>` : '';
}

/** Impact of the change: headline numbers, who it lands on (by occupation, place, income), opinion, the rules responsible, then individuals. */
function tabImpact(): string {
  const [va, vb] = versionPair();
  const a = S.compiled[va], b = S.compiled[vb];
  if (!a || !b) return `<p class="hint">Run the simulation first: the law has to be compiled before it can be run on anyone.</p>`;
  const crowd = S.def!.crowd, info = S.info!;
  const rs = rows(crowd, (c, _p, i) => crowdOutcome(c, i), vb, va);
  const changed = rs.filter((r) => r.changed).length, worse = rs.filter((r) => r.changed && r.worse).length;
  let money = 0;
  rs.forEach((r, i) => { const ia = impactOf(crowd[i], crowdOutcome(a, i)); if (r.im && ia) money += r.im.moneyINR - ia.moneyINR; });
  const by = (key: (p: Persona) => string) => {
    const m = new Map<string, { n: number; of: number }>();
    crowd.forEach((p, i) => { const k = key(p); const e = m.get(k) ?? { n: 0, of: 0 }; e.of++; if (rs[i].changed) e.n++; m.set(k, e); });
    return [...m].map(([label, v]) => ({ label, ...v })).filter((x) => x.n).sort((x, y) => y.n - x.n).slice(0, 6);
  };
  const cuts = info.smog ? [25000, 75000] : [75000, 150000];
  const band = (p: Persona) => p.monthlyIncomeINR < cuts[0] ? `under ₹${cuts[0].toLocaleString('en-IN')} a month` : p.monthlyIncomeINR < cuts[1] ? `₹${cuts[0].toLocaleString('en-IN')} to ₹${cuts[1].toLocaleString('en-IN')}` : `over ₹${cuts[1].toLocaleString('en-IN')} a month`;
  // opinion among the residents the swarm interviewed
  const named = info.personas, nr = rows(named, (c, p) => outcomeOf(c, p.id), vb, va);
  const stance = (list: Persona[]) => { const r = list.map((p) => S.swarm.reactions[p.id]).filter(Boolean); const c = (s: string) => r.filter((x) => x.stance === s).length; return { n: r.length, s: c('support'), m: c('mixed'), o: c('oppose'), no: r.filter((x) => !x.willComply).length, wa: r.filter((x) => x.workaround).length }; };
  const hit = stance(named.filter((_p, i) => nr[i].changed)), rest = stance(named.filter((_p, i) => !nr[i].changed));
  const poll = (t: string, x: ReturnType<typeof stance>) => x.n ? `<div class="pollrow"><span>${t} · ${x.n}</span><div class="poll"><div style="flex:${x.s};background:#0d9f6e">${x.s || ''}</div><div style="flex:${x.m};background:#d9a12b">${x.m || ''}</div><div style="flex:${x.o};background:#e5484d">${x.o || ''}</div></div></div>` : '';
  // which rules produce the change, counted over the named residents
  const ruleN = new Map<string, number>();
  named.forEach((p, i) => { if (!nr[i].changed) return; const oa = outcomeOf(a, p.id)!, ob = outcomeOf(b, p.id)!; const ta = new Set(oa.effects.map((e) => normT(e.text))); for (const e of ob.effects) if (!ta.has(normT(e.text))) ruleN.set(e.ruleId, (ruleN.get(e.ruleId) ?? 0) + 1); });
  const topRules = [...ruleN].sort((x, y) => y[1] - x[1]).slice(0, 4);
  const tile = (v: string, l: string, cls = '') => `<div class="tile"><b class="${cls}">${v}</b><small>${l}</small></div>`;
  return `<p class="hint" style="padding-bottom:10px">${esc(verLabel(va))} → ${esc(verLabel(vb))}, run on ${crowd.length.toLocaleString()} synthetic residents. Counts come from executing the compiled law; rupee figures from a fixed cost model.</p>
    <div class="tiles">${tile(changed.toLocaleString(), 'get a different legal outcome')}${tile(worse.toLocaleString(), 'worse off', worse ? 'bad' : '')}${tile((changed - worse).toLocaleString(), 'better off', changed - worse ? 'ok' : '')}${tile(inrK(money), `income ${esc(info.moneyUnit)}`, money < 0 ? 'bad' : money > 0 ? 'ok' : '')}</div>
    ${changed ? barList('Who it lands on · by occupation', by((p) => p.occupation)) + barList(`By ${unitName()}`, by((p) => p.group)) + barList('By income', by(band)) : `<p class="hint">No resident's outcome changes at this setting. Try another stage.</p>`}
    <h3 class="sec">Before → after · all ${crowd.length.toLocaleString()} residents</h3>${beforeAfter(va, vb)}
    ${hit.n + rest.n ? `<h3 class="sec">What they say · ${hit.n + rest.n} role-played interviews</h3>${poll('Outcome changed', hit)}${poll('Outcome unchanged', rest)}<p class="prov">support · mixed · oppose. Among those whose outcome changed, ${hit.no} say they will not comply and ${hit.wa} describe a workaround.</p>` : `<h3 class="sec">What they say</h3><p class="hint">Not asked yet. Step 3 has ${esc(short(S.models.worker))} role-play the ${named.length} named residents, each briefed with their own outcome.</p>`}
    ${topRules.length ? `<h3 class="sec">The clauses doing it</h3>${topRules.map(([id, n]) => { const r = b.rules.find((x) => x.id === id); return `<div class="rule"><button class="rid" data-rule="${esc(id)}" data-ver="${vb}">${esc(id)}</button><b>${esc(r?.clause ?? '')}</b> <span class="mute" style="float:right">${n} named residents</span><div class="eff">${esc(r?.plain ?? '')}</div></div>`; }).join('')}` : ''}
    <h3 class="sec">Individuals you can talk to</h3>${changedList()}`;
}

function changedList(): string {
  const [va, vb] = versionPair();
  const a = S.compiled[va], b = S.compiled[vb];
  if (!a || !b) return '';
  const rows = S.info!.personas.filter((p) => differs(outcomeOf(a, p.id), outcomeOf(b, p.id)));
  if (!rows.length) return `<p class="hint">No named resident's outcome changes between A and B at this setting.</p>`;
  const amt = (S.def?.amountLabels ? Object.keys(S.def.amountLabels) : []).slice(-1)[0];
  return rows.slice(0, 80).map((p) => {
    const oa = outcomeOf(a, p.id)!, ob = outcomeOf(b, p.id)!;
    const va = amt ? oa.amounts?.[amt] : undefined, vb = amt ? ob.amounts?.[amt] : undefined;
    const move = va !== undefined && vb !== undefined && va !== vb
      ? `<span class="money">₹${Math.round(va).toLocaleString('en-IN')} → <b class="${vb < va ? 'ok' : 'bad'}">₹${Math.round(vb).toLocaleString('en-IN')}</b></span>`
      : `<span><span class="badge ${oa.status}">${oa.status}</span> → <span class="badge ${ob.status}">${ob.status}</span></span>`;
    return `<div class="loop" data-pick="${p.id}"><div class="t"><span>${esc(p.name)}</span>${move}</div><div class="mute" style="font-size:11.5px">${esc(p.occupation)} · ${esc(p.locality)}</div></div>`;
  }).join('');
}

function tabRules(): string {
  const v = currentVersion();
  const c = S.compiled[v];
  if (!c) return `<p class="hint">${S.busy.compile ? 'Compiling the source document into executable rules…' : 'Not compiled yet.'}</p>`;
  const nVer = Object.keys(S.compiled).length;
  const code = c.code.split('\n').map((l) => (S.focusRule && new RegExp(`['"\`]${S.focusRule}['"\`]`).test(l) ? `<span class="hl">${esc(l)}</span>` : esc(l))).join('\n');
  return `<div class="lawhd"><h2>${esc(c.title)}</h2><p>${esc(c.summary)}</p></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap"><button id="code">${S.showCode ? 'Hide' : 'Show'} compiled code (${c.code.split('\n').length} lines)</button>${S.compiled.A && S.compiled.B ? `<button id="replayexec">▶ Replay execution on ${S.def!.crowd.length.toLocaleString()}</button>` : ''}</div>
    ${S.showCode ? `<pre class="code">${code}</pre>` : ''}
    <div style="height:10px"></div>
    ${[...c.rules].sort((x, y) => x.versions.length - y.versions.length).map((r) => `<div class="rule ${S.focusRule === r.id ? 'focus' : ''}" id="rule-${esc(r.id)}"><div><button class="rid" data-rule="${esc(r.id)}" data-ver="${v}">${esc(r.id)}</button><b>${esc(r.clause)}</b> ${r.versions.length < nVer ? `<span class="chip" style="border-color:rgba(217,119,6,.5);color:#a85a00">only in ${esc(r.versions.join(', '))}</span>` : ''}<span class="${r.quoteVerified ? 'ok' : 'bad'}" style="float:right;font-size:11px">${r.quoteVerified ? '✓ quote found in source' : '✗ quote not in source'}</span></div><div class="eff">${esc(r.plain)}</div><div class="src">“${esc(r.quote)}”</div></div>`).join('')}`;
}

const unitName = () => /india/.test(S.info!.geo.file) ? 'state' : 'district';
const pct = (a: number, b: number) => b ? `${Math.round((a / b) * 100)}%` : '—';

/** The step from a few interviews to the whole population: a function the lead model wrote, scored on residents it never saw. */
function opinionCard(): string {
  const m = S.opinion;
  if (!m) return S.busy.opinion ? `<h3 class="sec">From ${Object.keys(S.swarm.reactions).length} interviews to ${S.def!.crowd.length.toLocaleString()} residents</h3><p class="hint">${esc(short(S.models.lead))} is writing a behaviour model from the interviews…</p>` : '';
  const c = m.crowd.counts, n = c.support + c.mixed + c.oppose;
  const beats = m.test.stanceCorrect > m.baseline.correct;
  const tile = (v: string, l: string, cls = '') => `<div class="tile"><b class="${cls}">${v}</b><small>${l}</small></div>`;
  return `<h3 class="sec">From ${m.train.n + m.test.n} interviews to ${n.toLocaleString()} residents</h3>
    <p class="hint" style="padding-top:0">${esc(short(m.model))} read ${m.train.n} of the interviews and wrote a function <code>predict(resident, before, after)</code>. ${m.test.n} interviews were held back to test it, then it was run on every resident.</p>
    <div class="tiles">${tile(`${m.test.stanceCorrect}/${m.test.n}`, `held-out stance right · ${pct(m.test.stanceCorrect, m.test.n)}`, beats ? 'ok' : 'warn')}${tile(`${m.baseline.correct}/${m.test.n}`, `always guessing "${m.baseline.stance}"`)}${tile(`${m.test.complyCorrect}/${m.test.n}`, 'held-out compliance right')}${tile(c.wontComply.toLocaleString(), 'predicted not to comply', c.wontComply ? 'warn' : '')}</div>
    ${beats ? '' : `<p class="prov">On the held-out residents the function does no better than guessing the most common answer. Read the map as a rough projection only.</p>`}
    <div class="poll"><div style="flex:${c.support};background:#0d9f6e">${c.support.toLocaleString()}</div><div style="flex:${c.mixed};background:#d9a12b">${c.mixed.toLocaleString()}</div><div style="flex:${c.oppose};background:#e5484d">${c.oppose.toLocaleString()}</div></div>
    <div class="prov">predicted support · mixed · oppose across all residents${m.cached ? ' · saved run' : ` · ${(m.ms / 1000).toFixed(0)}s`}${m.mock ? ' · MOCK, no model was called' : ''}</div>
    <p class="quote" style="font-style:normal">${esc(m.rationale)}</p>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0"><button id="opmap" class="${S.view === 'opinion' ? 'on' : ''}">${S.view === 'opinion' ? 'Showing predicted opinion on the map' : 'Show predicted opinion on the map'}</button><button id="replayop">▶ Replay predict() on ${n.toLocaleString()}</button></div>
    <details><summary>The function it wrote</summary><pre class="code">${esc(m.code)}</pre></details>`;
}

function tabSwarm(): string {
  const sw = S.swarm;
  const groups = Object.keys(sw.workers);
  const res = sw.result;
  const ready = S.compiled.A && S.compiled.B;
  const rs = Object.values(sw.reactions);
  const cnt = (s: string) => rs.filter((r) => r.stance === s).length;
  const name = (id: string) => S.info!.personas.find((p) => p.id === id)?.name ?? id;
  const leadName = short(res?.stats.leadModel || sw.leadModel || S.models.lead);
  const workerName = short(res?.stats.workerModel || sw.workerModel || S.models.worker);
  return `
    <div style="display:flex;gap:6px;margin-bottom:10px"><button class="primary" id="swarm" ${!ready || S.busy.swarm ? 'disabled' : ''}>${S.busy.swarm ? 'Swarm running…' : res ? '↻ Re-run swarm live' : '▶ Run resident swarm'}</button>${res ? `<span class="prov" style="align-self:center">${res.cached ? 'replayed from a saved run' : `${(res.stats.ms / 1000).toFixed(0)}s · ${res.stats.tokens.toLocaleString()} tokens`}</span>` : ''}</div>
    ${groups.length ? `<div class="orch">
      <div class="node lead ${sw.lead === 'run' ? 'run' : sw.lead === 'done' ? 'done' : ''}">Lead · ${esc(leadName)}<br><span class="mute" style="font-weight:400">${sw.lead === 'run' ? 'reading every reaction, hunting loopholes…' : sw.lead === 'done' ? 'loopholes found, amendment drafted' : 'waiting for workers'}</span></div>
      <div class="mute" style="font-size:10.5px">▲ ${groups.length} parallel workers · ${esc(workerName)} · one per ${unitName()} ▲</div>
      <div class="workers">${groups.map((g) => { const w = sw.workers[g]; return `<div class="node ${w.state === 'run' ? 'run' : w.state === 'done' ? 'done' : w.state === 'err' ? 'err' : ''}">${esc(g)}<small>${w.n} residents${w.ms ? ` · ${(w.ms / 1000).toFixed(1)}s` : ''}</small></div>`; }).join('')}</div>
    </div>` : `<p class="hint">One worker agent per district plays that district's residents, each briefed with the exact legal outcome the compiled law gave them. The lead model then reads every reaction and extracts the loopholes.</p>`}
    ${rs.length ? `<h3 class="sec">Synthetic poll · ${rs.length} residents</h3><div class="poll"><div style="flex:${cnt('support')};background:#0d9f6e">${cnt('support') || ''}</div><div style="flex:${cnt('mixed')};background:#d9a12b">${cnt('mixed') || ''}</div><div style="flex:${cnt('oppose')};background:#e5484d">${cnt('oppose') || ''}</div></div><div class="prov">support · mixed · oppose — ${rs.filter((r) => !r.willComply).length} say they will not comply</div>` : ''}
    ${res ? `<div class="quote" style="font-style:normal">${esc(res.synthesis.headline)}</div>
      ${opinionCard()}
      <h3 class="sec">Loopholes residents will use</h3>
      ${res.synthesis.loopholes.map((l, i) => `<div class="loop" data-loop="${i}"><div class="t"><span>${esc(l.title)}</span><span class="sev ${l.severity}">${l.severity}</span></div><div class="eff">${esc(l.mechanism)}</div><div class="eff mute">Gap: ${esc(l.clauseGap)} · ${l.personaIds.length} residents</div><div class="eff ok">Patch: ${esc(l.patch)}</div></div>`).join('')}
      <h3 class="sec">AI-drafted amendment (not official text)</h3>
      <textarea id="amend" rows="7">${esc(S.amendment)}</textarea>
      <button class="primary" id="patch" style="margin-top:6px" ${S.busy.patch ? 'disabled' : ''}>${S.busy.patch ? 'Compiling B + amendment…' : 'Compile B + amendment as version C'}</button>
      <h3 class="sec">Townhall · ${esc(res.synthesis.townhall.group)}</h3>
      <button id="talk">${S.speaking >= 0 ? '■ Stop' : '🔊 Play the argument'}</button>
      ${res.synthesis.townhall.lines.map((l, i) => `<div class="line ${S.speaking === i ? 'say' : ''}"><b>${esc(name(l.personaId).split(' ')[0])}</b><span>${esc(l.text)}</span></div>`).join('')}` : ''}`;
}

function tabGap(): string {
  const vs = S.info!.versions.map((v) => v.id);
  const row = (model: string, by: Record<string, Compiled | undefined>, lead: boolean) => {
    const cs = vs.map((v) => by[v]).filter(Boolean) as Compiled[];
    if (!cs.length) return `<tr><td>${esc(short(model))}</td><td colspan="4" class="mute">not run</td></tr>`;
    const gp = cs.reduce((s, c) => s + (c.golden?.passed ?? 0), 0), gt = cs.reduce((s, c) => s + (c.golden?.total ?? 0), 0);
    // all versions come from one model call, so rules shared between versions count once and time is not summed
    const ids = new Set(cs.flatMap((c) => c.rules.map((r) => r.id)));
    const okIds = new Set(cs.flatMap((c) => c.rules.filter((r) => r.quoteVerified).map((r) => r.id)));
    const parse = cs.some((c) => c.stats.parseError);
    const errs = cs.reduce((s, c) => s + c.stats.runtimeErrors, 0);
    const quotes = parse ? '<span class="bad">rules not valid JSON</span>' : `<span class="${okIds.size === ids.size ? 'ok' : 'warn'}">${okIds.size}/${ids.size}</span>`;
    return `<tr class="${lead ? 'lead' : ''}"><td>${esc(short(model))}</td><td class="${gt && gp === gt ? 'ok' : gt ? 'bad' : ''}">${gt ? `${gp}/${gt}` : '—'}</td><td>${quotes}</td><td class="${errs ? 'bad' : ''}">${errs}</td><td>${(Math.max(...cs.map((c) => c.stats.ms)) / 1000).toFixed(0)}s</td></tr>`;
  };
  const fails = S.gapModel ? vs.flatMap((v) => (S.baseline[S.gapModel!]?.[v]?.golden?.results ?? []).filter((r) => !r.pass).map((r) => ({ v, r }))) : [];
  const leadFails = vs.flatMap((v) => (S.compiled[v]?.golden?.results ?? []).filter((r) => !r.pass).map((r) => ({ v, r })));
  const gaps = gapSet();
  const fmtE = (e: { flags?: Record<string, boolean>; amounts?: Record<string, number> }) => [...Object.entries(e.flags ?? {}).map(([k, v]) => `${S.info!.flagLabels[k] ?? k}: ${v ? 'yes' : 'no'}`), ...Object.entries(e.amounts ?? {}).map(([k, v]) => `${S.info!.amountLabels[k] ?? k}: ₹${Math.round(v).toLocaleString('en-IN')}`)].join(', ');
  const gotE = (r: { expected: { flags?: Record<string, boolean>; amounts?: Record<string, number> }; got: { status: string; flags: Record<string, boolean>; amounts: Record<string, number> } }) => r.got.status === 'error' ? 'a runtime error' : fmtE({ flags: Object.fromEntries(Object.keys(r.expected.flags ?? {}).map((k) => [k, !!r.got.flags[k]])), amounts: Object.fromEntries(Object.keys(r.expected.amounts ?? {}).map((k) => [k, Number(r.got.amounts?.[k] ?? NaN)])) });
  const x = S.cross;
  const crossOpts = [...new Set([S.models.worker, ...S.models.baselines])];
  const orderedCross = [...crossOpts.filter((m) => S.cachedCrossModels.includes(m)), ...crossOpts.filter((m) => !S.cachedCrossModels.includes(m))];
  const crossBtns = orderedCross.map((m) => {
    const isCached = S.cachedCrossModels.includes(m);
    const active = x?.other === m;
    return `<button data-cross="${esc(m)}" class="${active ? 'on' : ''}" ${S.busy.cross || !S.compiled.B ? 'disabled' : ''}>${active ? '✓ ' : ''}${esc(short(m))}${isCached ? ' · saved' : ''}</button>`;
  }).join('');
  const cross = `<h3 class="sec">Independent second compile</h3>
    <p class="hint" style="padding-top:0">A second model compiles the same text without seeing ${esc(short(S.models.lead))}'s program. Both programs run on all ${S.def!.crowd.length.toLocaleString()} residents; any disagreement pinpoints a clause interpretation difference.</p>
    <div class="seg" style="margin-bottom:10px">${crossBtns}</div>
    ${x ? `<table class="score"><tr><th>Version</th><th>Same status</th><th>Same in every field</th></tr>${x.versions.map((v) => `<tr><td>${esc(verLabel(v.version))}</td><td class="${v.statusAgree === v.n ? 'ok' : 'warn'}">${v.statusAgree.toLocaleString()} / ${v.n.toLocaleString()}</td><td class="${v.fullAgree === v.n ? 'ok' : 'warn'}">${v.fullAgree.toLocaleString()} / ${v.n.toLocaleString()} · ${pct(v.fullAgree, v.n)}</td></tr>`).join('')}</table>
      <p class="prov" style="margin:-4px 0 10px">${esc(short(x.lead))} against ${esc(short(x.other))} · ${x.cached ? 'saved run' : `${(x.otherMs / 1000).toFixed(0)}s`}</p>
      ${x.disagreements.length ? `<h3 class="sec">Residents the two programs decide differently</h3>${x.disagreements.map((d) => `<div class="case" data-pick="${esc(d.personaId)}"><b>${esc(d.name)}</b> · ${esc(verLabel(d.version))}<div class="eff">${esc(short(x.lead))}: ${esc(d.lead)}</div><div class="eff warn">${esc(short(x.other))}: ${esc(d.other)}</div></div>`).join('')}` : `<p class="hint">Both independent programs agreed on every named resident.</p>`}` : ''}`;
  if (!S.def!.golden.length) return `<p class="hint" style="padding-top:0">This document was supplied at run time, so nobody has written test cases for it. The check that remains is a second, independent compile.</p>${cross}`;
  return `<p class="hint" style="padding-top:0">Same prompt, same documents, same sandbox. Each model's compiled law is scored on ${S.def!.golden.length} hand-written cases whose answers follow directly from the cited clause.</p>
    <table class="score"><tr><th>Model</th><th>Test cases</th><th>Quotes found</th><th>Crashes</th><th>Time</th></tr>
      ${row(S.models.lead, S.compiled, true)}${S.models.baselines.map((m) => row(m, S.baseline[m] ?? {}, false)).join('')}</table>
    <p class="prov" style="margin:-4px 0 12px">Sonnet 4.6 runs without extended thinking. With it on, it used a full 32k-token budget thinking and wrote no answer, so its row is its direct answer.</p>
    <div class="seg" style="margin-bottom:10px">${S.models.baselines.map((m) => `<button data-gap="${m}" class="${S.gapModel === m ? 'on' : ''}" ${S.busy.gap ? 'disabled' : ''}>${S.baseline[m]?.B ? 'Show' : 'Run'} ${esc(short(m))}</button>`).join('')}</div>
    ${S.gapModel && S.baseline[S.gapModel]?.B ? `<button id="showgap" class="${S.showGap ? 'on' : ''}">${S.showGap ? `Showing ${gaps.size} residents it gets differently (teal rings)` : 'Ring the residents it gets differently on the map'}</button>` : ''}
    ${fails.length ? `<h3 class="sec">Where ${esc(short(S.gapModel!))} misreads the law</h3>${fails.map(({ v, r }) => `<div class="case"><b>Version ${v}:</b> ${esc(r.label)}<div class="eff">Expected ${esc(fmtE(r.expected))} — ${esc(r.why)}</div><div class="eff bad">Got ${esc(gotE(r))}</div></div>`).join('')}` : S.gapModel && S.baseline[S.gapModel]?.B ? `<p class="hint">${esc(short(S.gapModel))} passes every test case on these documents.</p>` : ''}
    ${leadFails.length ? `<h3 class="sec">Where ${esc(short(S.models.lead))} misses</h3>${leadFails.map(({ v, r }) => `<div class="case"><b>Version ${v}:</b> ${esc(r.label)}<div class="eff">Expected ${esc(fmtE(r.expected))} — ${esc(r.why)}</div><div class="eff bad">Got ${esc(gotE(r))}</div></div>`).join('')}` : ''}
    ${cross}`;
}

const TAB_TITLE: Record<Tab, string> = { rules: 'The law, as code', flips: 'Impact · who it hits', resident: 'Resident', swarm: 'Ask the residents', gap: 'Other models on the same documents' };

function renderDrawer() {
  const el = $('drawer');
  if (!S.info || !S.tab) { el.className = ''; el.innerHTML = ''; return; }
  const tab = S.tab;
  const body = tab === 'resident' ? tabResident() : tab === 'flips' ? tabImpact() : tab === 'rules' ? tabRules() : tab === 'swarm' ? tabSwarm() : tabGap();
  const prevScroll = el.dataset.tab === tab ? el.querySelector('.scroll')?.scrollTop ?? 0 : 0;
  el.className = 'open';
  el.dataset.tab = tab;
  el.innerHTML = `<div class="glass sheet"><div class="hd"><h2>${tab === 'resident' ? '<button id="back">‹ all</button>' : ''}${TAB_TITLE[tab]}</h2><button id="close" aria-label="Close">×</button></div><div class="scroll body">${body}</div></div>`;
  (el.querySelector('.scroll') as HTMLElement).scrollTop = prevScroll;
  el.querySelectorAll<HTMLButtonElement>('[data-rule]').forEach((b) => (b.onclick = () => {
    const ver = b.dataset.ver!;
    if (S.compiled[ver]) S.view = ver as View;
    S.focusRule = b.dataset.rule!; S.tab = 'rules'; S.showCode = true; paintScene(); render();
    document.getElementById(`rule-${S.focusRule}`)?.scrollIntoView({ block: 'center' });
  }));
  el.querySelectorAll<HTMLElement>('[data-pick]').forEach((b) => (b.onclick = () => pick(b.dataset.pick!)));
  el.querySelectorAll<HTMLElement>('[data-loop]').forEach((b) => (b.onclick = () => {
    const l = S.swarm.result!.synthesis.loopholes[Number(b.dataset.loop)];
    const states: Record<string, BeaconState> = {};
    for (const p of S.info!.personas) states[p.id] = l.personaIds.includes(p.id) ? { color: '#ffa62b', intensity: 1, pulse: true } : { color: '#94a0b4', intensity: 0.12 };
    S.scene?.setBeaconStates(states, 500);
  }));
  el.querySelectorAll<HTMLButtonElement>('[data-gap]').forEach((b) => (b.onclick = () => void runGap(b.dataset.gap!)));
  el.querySelectorAll<HTMLButtonElement>('[data-cross]').forEach((b) => (b.onclick = () => void runCross(false, b.dataset.cross!)));
  const on = (id: string, fn: () => void) => { const x = document.getElementById(id); if (x) x.onclick = fn; };
  on('close', () => { S.tab = null; S.selected = null; S.scene?.setSelected(null); S.scene?.resetCamera(900); render(); });
  on('back', () => { S.tab = 'flips'; S.selected = null; S.scene?.setSelected(null); S.scene?.resetCamera(900); render(); });
  on('code', () => { S.showCode = !S.showCode; render(); });
  on('replayexec', () => { const [va, vb] = versionPair(); void execute(va, vb); });
  on('replayop', () => { void executeOpinion(); });
  on('swarm', () => void runSwarm(!!S.swarm.result));
  on('patch', () => void runPatch());
  on('talk', () => talk());
  on('opmap', () => { S.view = S.view === 'opinion' ? 'delta' : 'opinion'; paintScene(); render(); });
  on('showgap', () => { S.showGap = !S.showGap; paintScene(); render(); });
  const am = document.getElementById('amend') as HTMLTextAreaElement | null;
  if (am) am.oninput = () => { S.amendment = am.value; };
}

// ───────── thought bubbles over the map ─────────

function addBubble(p: Persona, text: string, ms = 5200, cls = '') {
  if (!text) return;
  const el = document.createElement('div');
  el.className = `bubble ${cls}`;
  el.textContent = text;
  $('bubbles').appendChild(el);
  S.bubbles.push({ lon: p.lon, lat: p.lat, el, until: performance.now() + ms });
  placeBubbles();
}
function clearBubbles() { for (const b of S.bubbles) b.el.remove(); S.bubbles = []; }
function placeBubbles() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const project = (S.scene as any)?.project as undefined | ((lon: number, lat: number, lift?: number) => { x: number; y: number; visible: boolean });
  const now = performance.now();
  S.bubbles = S.bubbles.filter((b) => { if (b.until < now) { b.el.remove(); return false; } return true; });
  if (!project) return;
  const W = window.innerWidth, H = window.innerHeight;
  const rightBound = S.tab ? W - 500 : W - 16;
  const bottomBound = S.execRun || S.consoleText ? H - 360 : H - 95;
  const placed: { x: number; y: number }[] = [];
  for (const b of S.bubbles) {
    const isSay = b.el.classList.contains('say');
    const at = project.call(S.scene, b.lon, b.lat, 3.2);
    let ok = at.visible && at.x > 110 && at.x < rightBound - 100 && at.y > 70 && at.y < bottomBound;
    // Keep clear of top-left control card & top-right KPI card (accounting for half bubble width)
    if (ok && !isSay && at.x < 575 && at.y < 255) ok = false;
    if (ok && !isSay && at.x > rightBound - 475 && at.y < 235) ok = false;
    if (ok && !isSay) {
      for (const q of placed) {
        if (Math.abs(q.x - at.x) < 195 && Math.abs(q.y - at.y) < 52) { ok = false; break; }
      }
    }
    if (ok) placed.push({ x: at.x, y: at.y });
    b.el.style.opacity = ok ? (b.until - now < 500 ? '0' : '1') : '0';
    b.el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translate(-50%, -100%)`;
  }
}
setInterval(() => {
  if (!S.info || S.speaking >= 0 || S.execRun || document.hidden) return;
  const withB = S.info.personas.filter((p) => S.swarm.reactions[p.id]?.bubble);
  if (!withB.length || S.bubbles.length >= 5) return;
  const p = withB[Math.floor(Math.random() * withB.length)];
  addBubble(p, S.swarm.reactions[p.id].bubble);
}, 1300);

function cleanConsoleText(raw: string): string {
  return raw
    .replace(/<\/?(?:rationale|code|title|summary|rules|spec|schema|outcome|generator)>/gi, '')
    .replace(/```[a-z]*\n?/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function friendlyError(msg: string): string {
  if (/NO_LIVE=1/i.test(msg)) return 'Live API calls are paused (NO_LIVE=1). Saved runs replay instantly; start without NO_LIVE to run live.';
  if (/credit balance is too low/i.test(msg)) return 'Anthropic API credit balance is low — saved runs still replay instantly.';
  return msg;
}

function renderConsole() {
  const el = $('console');
  el.className = S.consoleText ? 'show' : '';
  if (!S.consoleText) { el.innerHTML = ''; return; }
  const live = !S.consoleT1;
  const secs = S.consoleT0 ? ((S.consoleT1 || performance.now()) - S.consoleT0) / 1000 : 0;
  const cleaned = cleanConsoleText(S.consoleText);
  const chars = cleaned.length;
  const metaText = chars
    ? `${S.consoleReplay ? 'saved run, replayed · ' : live ? 'live · ' : ''}${chars.toLocaleString()} chars · ${secs.toFixed(0)}s`
    : `${live ? 'working… · ' : ''}${secs.toFixed(0)}s`;
  el.innerHTML = `<div class="hd"><span class="dot ${live ? 'live' : ''}"></span><b>${esc(S.consoleTitle)}</b><span class="meta">${metaText}</span><button type="button" id="console-close" class="cclose" aria-label="Dismiss" title="Dismiss">×</button></div>${chars ? `<div class="stream"><pre>${esc(cleaned.slice(-1500))}</pre></div>` : ''}`;
  const cb = document.getElementById('console-close');
  if (cb) cb.onclick = () => { clearTimeout(consoleTimer); S.consoleText = ''; renderConsole(); };
}
let consoleTimer = 0;
function consoleStart(title: string) { clearTimeout(consoleTimer); S.consoleTitle = title; S.consoleText = S.consoleText || ' '; S.consoleT0 = performance.now(); S.consoleT1 = 0; S.consoleReplay = false; renderConsole(); }
function consoleDone(title: string) { S.consoleTitle = title; S.consoleT1 = performance.now(); renderConsole(); clearTimeout(consoleTimer); consoleTimer = window.setTimeout(() => { S.consoleText = ''; renderConsole(); }, 4500); }
setInterval(() => { if (S.consoleText && !S.consoleT1) renderConsole(); }, 500);

// ───────── actions ─────────

function pick(id: string | null) {
  S.selected = id;
  if (id) {
    S.tab = 'resident';
    const r = S.swarm.reactions[id];
    if (r) { const pp = S.info!.personas.find((x) => x.id === id); if (pp) addBubble(pp, r.bubble, 6000); }
    const p = S.info!.personas.find((x) => x.id === id);
    if (p) S.scene?.focus(p.lon, p.lat, { ms: 900, distance: 150 });
  }
  S.scene?.setSelected(id);
  render();
}

async function compileSet(model: string, fresh: boolean, extra?: { id: string; text: string }[]): Promise<Record<string, Compiled> | null> {
  let out: Record<string, Compiled> | null = null;
  const n = S.info!.versions.length + (extra?.length ?? 0);
  await postSSE<CompileEvent>('/api/compile', { scenarioId: S.info!.id, model, fresh, extra }, (e) => {
    if (e.type === 'start') consoleStart(`${short(e.model || model)} is reading ${n} versions of the law and writing them as one program`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    else if (e.type === 'delta') { S.consoleText += e.text; if ((e as any).replay) S.consoleReplay = true; renderConsole(); }
    else if (e.type === 'done') out = e.compiled;
    else if (e.type === 'error') { S.consoleText += `\n${friendlyError(e.error)}`; renderConsole(); }
  });
  return out;
}

/** Fallback when the execution stream is unavailable: fill the map in a west-to-east sweep. */
function reveal(ms = 2600): Promise<void> {
  const t0 = performance.now();
  const n = S.def!.crowd.length;
  S.revealed = new Uint8Array(n);
  return new Promise((done) => {
    const tick = () => {
      const t = Math.min(1, (performance.now() - t0) / ms);
      for (let i = 0; i < n; i++) S.revealed![i] = S.order[i] <= t ? 1 : 0;
      paintScene(); renderTR();
      if (t < 1) setTimeout(tick, 170); else { S.revealed = null; done(); }
    };
    tick();
  });
}

/**
 * Runs the compiled program over every resident on the server and plays it back: the panel shows the code, the calls
 * and the rules firing, and each batch of residents the program reaches takes its colour on the map.
 */
async function execute(base: string, target: string): Promise<void> {
  const a = S.compiled[base], b = S.compiled[target];
  if (!a || !b) return;
  const host = $('exec');
  S.execRun?.cancel();
  S.revealed = new Uint8Array(S.def!.crowd.length);
  S.consoleText = ''; renderConsole();
  host.className = 'show';
  paintScene();
  let dirty = false;
  const timer = window.setInterval(() => { if (dirty) { dirty = false; paintScene(); renderTR(); } }, 240);
  const sid = S.info!.id;
  let dismissed = false;
  try {
    const run = runExecution({
      host, scenarioId: sid, baseKey: a.key, targetKey: b.key, ctx: S.ctx, code: b.code, modelName: short(b.model),
      onBatch: (idx) => { if (S.info?.id !== sid || !S.revealed) return; for (const i of idx) S.revealed[i] = 1; dirty = true; },
      onSample: (idx, col) => { const p = S.def?.crowd[idx]; if (p) S.scene?.pulsePoint?.(p.lon, p.lat, col ?? '#2dd4bf', 620); },
      onDismiss: () => { dismissed = true; },
    });
    S.execRun = run;
    await run.done;
  } catch (e) {
    console.warn('execution stream failed, falling back to a sweep:', e);
    host.className = ''; host.innerHTML = '';
    if (S.info?.id === sid) await reveal();
  }
  clearInterval(timer);
  S.execRun = null;
  if (S.info?.id !== sid) return;
  S.revealed = null;
  paintScene(); render();
  if (!dismissed) await sleep(2400); // leave the finished run on screen long enough to read
  if (!S.execRun) { host.className = ''; host.innerHTML = ''; }
}

/** Animates the lead model's predict(p, before, after) function running across every resident on the 3D map. */
async function executeOpinion(): Promise<void> {
  if (!S.opinion || !S.def || !S.info || !S.compiled.A || !S.compiled.B) return;
  const sid = S.info.id;
  const host = $('exec');
  S.execRun?.cancel();
  S.consoleText = ''; renderConsole();
  S.view = 'opinion';
  S.revealed = new Uint8Array(S.def.crowd.length);
  host.className = 'show';
  paintScene(); render();
  let dirty = false;
  const timer = window.setInterval(() => { if (dirty) { dirty = false; paintScene(); renderTR(); } }, 220);
  const ck = ctxKey();
  const beforeStatus = S.compiled.A.crowd?.[ck]?.status ?? '';
  const afterStatus = S.compiled.B.crowd?.[ck]?.status ?? '';
  let dismissed = false;
  try {
    const run = runOpinionExecution({
      host, opinion: S.opinion, crowd: S.def.crowd, beforeStatus, afterStatus, modelName: short(S.opinion.model),
      onBatch: (idx) => { if (S.info?.id !== sid || !S.revealed) return; for (const i of idx) S.revealed[i] = 1; dirty = true; },
      onSample: (idx, col) => { const p = S.def?.crowd[idx]; if (p) S.scene?.pulsePoint?.(p.lon, p.lat, col, 640); },
      onDismiss: () => { dismissed = true; },
    });
    S.execRun = run;
    await run.done;
  } catch (e) {
    console.warn('opinion execution failed:', e);
  }
  clearInterval(timer);
  S.execRun = null;
  if (S.info?.id !== sid) return;
  S.revealed = null;
  paintScene(); render();
  if (!dismissed) await sleep(2200);
  if (!S.execRun) { host.className = ''; host.innerHTML = ''; }
}

async function compileBoth(fresh: boolean) {
  if (S.busy.compile) return;
  S.busy.compile = true;
  if (fresh) S.compiled = {};
  S.consoleText = '';
  render();
  const sid = S.info!.id;
  const set = await compileSet(S.models.lead, fresh);
  if (S.info!.id !== sid) return;
  S.busy.compile = false;
  if (!set) { consoleDone('Compile failed.'); render(); return; }
  S.compiled = set;
  S.view = 'delta';
  S.cross = null; S.opinion = null;
  render();
  await execute('A', 'B');
  render();
}

/** One button for the whole story: compile the law, run it on everyone, then ask the residents. */
async function runAll() {
  if (!(S.compiled.A && S.compiled.B)) {
    await compileBoth(false);
    if (!S.compiled.B) return;
    await sleep(1200);
  }
  if (!S.swarm.result) await runSwarm(false);
}

/** Step from the interviewed residents to everyone: the lead writes predict(), it is scored on held-out interviews, then run on the crowd. */
async function runOpinion(fresh = false) {
  if (S.busy.opinion || !S.swarm.result || !S.compiled.A || !S.compiled.B) return;
  S.busy.opinion = true; S.consoleText = ''; render();
  let err = '';
  await postSSE<OpinionEvent>('/api/opinion', { scenarioId: S.info!.id, aKey: S.compiled.A.key, bKey: S.compiled.B.key, ctx: S.ctx, reactions: S.swarm.reactions, fresh }, (e) => {
    if (e.type === 'start') consoleStart(`${short(e.model)} is writing a behaviour model from ${e.train} interviews; ${e.test} are held back to test it`);
    else if (e.type === 'delta') { S.consoleText += e.text; renderConsole(); }
    else if (e.type === 'done') S.opinion = e.model;
    else if (e.type === 'error') { err = friendlyError(e.error); S.consoleText += `\n${err}`; renderConsole(); }
  });
  S.busy.opinion = false;
  if (S.opinion) {
    render();
    await executeOpinion();
  } else {
    consoleDone(`Behaviour model not available${err ? ': ' + err : ''}`);
    render();
  }
}

/** A second model compiles the same text on its own; the two programs are compared on every resident. */
async function runCross(fresh = false, model?: string) {
  if (S.busy.cross || !S.compiled.B) return;
  S.busy.cross = true; S.consoleText = ''; render();
  let err = '';
  await postSSE<CrossCheckEvent>('/api/crosscheck', { scenarioId: S.info!.id, model, fresh }, (e) => {
    if (e.type === 'start') consoleStart(`${short(e.model)} is compiling the same documents independently`);
    else if (e.type === 'delta') { S.consoleText += e.text; renderConsole(); }
    else if (e.type === 'done') S.cross = e.result;
    else if (e.type === 'error') { err = friendlyError(e.error); S.consoleText += `\n${err}`; renderConsole(); }
  });
  S.busy.cross = false;
  consoleDone(S.cross ? 'Two independent programs compared on every resident.' : (err || 'Cross-check failed.'));
  render();
}

/** Builds a whole new scenario from a document: the lead designs the residents it needs, writes their generator, then compiles the law. */
async function runStudio(req: StudioRequest) {
  if (S.busy.studio) return;
  S.busy.studio = true; S.consoleText = ''; render();
  let id = '';
  await postSSE<StudioEvent>('/api/studio', req, (e) => {
    if (e.type === 'stage' && e.stage !== 'population') { S.consoleText = ''; consoleStart(e.stage === 'design' ? `${short(e.model ?? S.models.lead)} is reading your document and writing a population generator for it` : `${short(e.model ?? S.models.lead)} is compiling your document into code`); }
    else if (e.type === 'delta') { S.consoleText += e.text; if (e.replay) S.consoleReplay = true; renderConsole(); }
    else if (e.type === 'population') { S.consoleText += `\n\n// generator ran ${(e.named + e.crowd).toLocaleString()} times, ${e.generatorErrors} errors\n// each resident now has: ${e.fields.join(', ')}\n// e.g. ${JSON.stringify(e.sample[0]).slice(0, 420)}`; renderConsole(); }
    else if (e.type === 'done') id = e.scenarioId;
    else if (e.type === 'error') { S.consoleText += `\n${friendlyError(e.error)}`; renderConsole(); }
  });
  S.busy.studio = false;
  if (!id) { consoleDone('Could not build a scenario from that document.'); render(); return; }
  consoleDone('Scenario built. Loading its residents onto the map.');
  const r = await (await fetch('/api/scenarios')).json();
  S.scenarios = r.scenarios;
  await loadScenario(id);
  await compileBoth(false);
}

async function runGap(model: string) {
  S.gapModel = model; S.tab = 'gap';
  if (S.baseline[model]?.B) { S.showGap = true; paintScene(); render(); return; }
  S.busy.gap = true; S.consoleText = ''; render();
  const set = await compileSet(model, false);
  if (set) S.baseline[model] = set;
  S.busy.gap = false; S.showGap = !!set;
  consoleDone(`${short(model)} finished compiling the same documents.`);
  paintScene(); render();
}

function wardsOfGroup(group: string): string[] {
  const g = group.split(' · ')[0];
  return S.geo!.wards.filter((w) => w.district === g).map((w) => w.id);
}

async function runSwarm(fresh: boolean) {
  if (S.busy.swarm || !S.compiled.A || !S.compiled.B) return;
  S.busy.swarm = true; S.tab = 'swarm'; clearBubbles();
  S.swarm = { workers: {}, groups: {}, lead: 'wait', leadModel: '', workerModel: '', result: null, reactions: {} };
  S.opinion = null; if (S.view === 'opinion') S.view = 'delta';
  S.consoleText = ''; render();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sc = S.scene as any;
  await postSSE<SwarmEvent>('/api/swarm', { scenarioId: S.info!.id, aKey: S.compiled.A.key, bKey: S.compiled.B.key, ctx: S.ctx, fresh }, (e) => {
    if (e.type === 'plan') { S.swarm.leadModel = e.leadModel; S.swarm.workerModel = e.workerModel; for (const g of e.groups) { S.swarm.workers[g.group] = { state: 'wait', n: g.personaIds.length }; S.swarm.groups[g.group] = g.personaIds; } }
    else if (e.type === 'worker_start') { S.swarm.workers[e.group].state = 'run'; sc?.pulseWards?.(wardsOfGroup(e.group), '#0f766e', 2500); }
    else if (e.type === 'worker_done') {
      S.swarm.workers[e.group] = { ...S.swarm.workers[e.group], state: 'done', ms: e.ms };
      for (const r of e.reactions) S.swarm.reactions[r.id] = r;
      { const r0 = e.reactions[Math.floor(Math.random() * e.reactions.length)]; const p0 = r0 && S.info!.personas.find((x) => x.id === r0.id); if (p0) addBubble(p0, r0.bubble); }
      sc?.pulseWards?.(wardsOfGroup(e.group), '#0d9f6e', 1200);
      const st: Record<string, BeaconState> = {};
      for (const p of S.info!.personas) { const r = S.swarm.reactions[p.id]; st[p.id] = r ? { color: r.stance === 'support' ? '#34d399' : r.stance === 'oppose' ? '#ff4d5e' : '#f5b83d', intensity: r.willComply ? 0.6 : 1, pulse: !r.willComply } : { color: '#94a0b4', intensity: 0.12 }; }
      S.scene?.setBeaconStates(st, 400);
    }
    else if (e.type === 'worker_error') S.swarm.workers[e.group].state = 'err';
    else if (e.type === 'lead_start') { S.swarm.lead = 'run'; S.consoleText = ''; consoleStart(`${short(S.swarm.leadModel || S.models.lead)} (lead) is reading every reaction and hunting for loopholes`); }
    else if (e.type === 'lead_delta') { S.consoleText += e.text; renderConsole(); return; }
    else if (e.type === 'done') { S.swarm.result = e.result; S.swarm.reactions = e.result.reactions; S.swarm.lead = 'done'; S.amendment = e.result.synthesis.amendmentText; }
    else if (e.type === 'error') { S.consoleText += `\n${friendlyError(e.error)}`; }
    render();
  });
  S.busy.swarm = false;
  consoleDone('Swarm finished.');
  render();
  if (S.swarm.result) { await sleep(900); await runOpinion(false); }
}

interface StudioSample { slug: string; title: string; place: 'delhi' | 'india'; before: string; after: string; source: string }

/** Bring your own document: either another version of the loaded law, or a different law the system has never seen. */
function openDoc() {
  const ready = !!(S.compiled.A && S.compiled.B);
  let mode: 'version' | 'new' = ready ? 'version' : 'new';
  let samples: StudioSample[] = [];
  const m = document.createElement('div');
  m.id = 'modal';
  document.body.appendChild(m);
  const lead = esc(short(S.models.live || S.models.lead));
  const draw = () => {
    m.innerHTML = `<div class="glass mcard"><h2>Run your own document</h2>
      <div class="seg2 mseg"><button data-mode="version" class="${mode === 'version' ? 'on' : ''}" ${ready ? '' : 'disabled'}>Another version of this law</button><button data-mode="new" class="${mode === 'new' ? 'on' : ''}">A different law</button></div>
      ${mode === 'version' ? `<p class="hint">Paste the full text of another version of this law: an official notification, a draft bill, next year's annexure. ${lead} compiles it live into the same program as the two loaded versions and runs it on the same residents. About 90 seconds.</p>
        <textarea id="doctext" rows="13" placeholder="Paste the document text here…"></textarea>`
      : `<p class="hint">Paste any policy that decides something about a person. ${lead} reads it, designs the facts a resident needs for it, writes a generator for that population, then compiles the document into code and runs it. Nothing about this law is prepared in advance. About three minutes.</p>
        ${samples.length ? `<div class="chips" style="margin-bottom:8px"><span class="mute" style="font-size:11.5px;align-self:center">Official documents on file:</span>${samples.map((x, k) => `<button class="chip" data-sample="${k}" title="${esc(x.source)}">${esc(x.title)}</button>`).join('')}</div>` : ''}
        <div class="mgrid"><label>Before <span class="mute">(earlier version; leave empty if there was no law)</span><textarea id="docbefore" rows="9" placeholder="Earlier version of the document, optional…"></textarea></label>
        <label>After <span class="mute">(the document to test)</span><textarea id="doctext" rows="9" placeholder="Paste the document text here…"></textarea></label></div>
        <div class="mrow" style="margin-top:8px"><span class="mute" style="font-size:12px">Residents of</span><label class="pick"><select id="docplace"><option value="delhi">Delhi-NCR</option><option value="india">India, all states</option></select></label></div>`}
      <div class="mrow"><input type="file" id="docfile" accept=".txt,.md,.text" /><span style="flex:1"></span><button id="doccancel">Cancel</button><button class="primary" id="docgo">${mode === 'version' ? 'Compile and run' : 'Build the scenario'}</button></div></div>`;
    const ta = m.querySelector('#doctext') as HTMLTextAreaElement;
    const before = m.querySelector('#docbefore') as HTMLTextAreaElement | null;
    const place = m.querySelector('#docplace') as HTMLSelectElement | null;
    if (place) place.value = unitName() === 'state' ? 'india' : 'delhi';
    m.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => (b.onclick = () => { mode = b.dataset.mode as 'version' | 'new'; draw(); }));
    m.querySelectorAll<HTMLButtonElement>('[data-sample]').forEach((b) => (b.onclick = () => { const x = samples[Number(b.dataset.sample)]; ta.value = x.after; if (before) before.value = x.before; if (place) place.value = x.place; }));
    (m.querySelector('#docfile') as HTMLInputElement).onchange = async (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) ta.value = await f.text(); };
    (m.querySelector('#doccancel') as HTMLButtonElement).onclick = () => m.remove();
    (m.querySelector('#docgo') as HTMLButtonElement).onclick = () => {
      const t = ta.value.trim();
      if (t.length < 200) { ta.focus(); return; }
      m.remove();
      if (mode === 'version') void runPatch(t);
      else void runStudio({ place: (place?.value ?? 'delhi') as 'delhi' | 'india', before: before?.value.trim() || undefined, after: t });
    };
    ta.focus();
  };
  draw();
  fetch('/api/studio/samples').then((r) => r.json()).then((r) => { samples = r.samples ?? []; if (mode === 'new' && samples.length && m.isConnected && !(m.querySelector('#doctext') as HTMLTextAreaElement).value) draw(); }).catch(() => {});
}

async function runPatch(doc?: string) {
  if (S.busy.patch || (!doc && !S.amendment.trim())) return;
  S.busy.patch = true; S.consoleText = ''; S.cLabel = doc ? 'Your document' : 'B + amendment'; render();
  const b = S.info!.versions.find((v) => v.id === 'B')!;
  const text = doc ?? `${b.text}\n\n---\n\nAMENDMENT TO THE ABOVE (forms part of this version and overrides any earlier clause it conflicts with)\n\n${S.amendment.trim()}`;
  const set = await compileSet(S.models.lead, false, [{ id: 'C', text }]);
  S.busy.patch = false;
  if (set?.C) { S.compiled = set; S.view = 'C'; S.tab = 'flips'; S.selected = null; render(); await execute('B', 'C'); }
  else consoleDone('Compile failed.');
  paintScene(); render();
}

function talk() {
  const res = S.swarm.result;
  if (!res) return;
  speechSynthesis.cancel();
  if (S.speaking >= 0) { S.speaking = -1; clearBubbles(); render(); return; }
  const lines = res.synthesis.townhall.lines;
  const speakers = [...new Set(lines.map((l) => l.personaId))];
  const voices = speechSynthesis.getVoices().filter((v) => /en-IN|hi-IN/.test(v.lang));
  const say = (i: number) => {
    if (i >= lines.length) { S.speaking = -1; clearBubbles(); S.scene?.setSelected(S.selected); S.scene?.resetCamera(1200); render(); return; }
    S.speaking = i; render();
    const l = lines[i];
    const k = speakers.indexOf(l.personaId);
    const p = S.info!.personas.find((x) => x.id === l.personaId);
    clearBubbles();
    if (p) { S.scene?.setSelected(p.id); S.scene?.focus(p.lon, p.lat, { ms: 800, distance: 130 }); addBubble(p, l.text, 15000, 'say'); }
    const u = new SpeechSynthesisUtterance(l.text);
    if (voices.length) u.voice = voices[k % voices.length];
    u.pitch = [1, 0.75, 1.3][k % 3]; u.rate = 1.02;
    u.onend = () => { if (S.speaking === i) say(i + 1); };
    u.onerror = () => { if (S.speaking === i) say(i + 1); };
    speechSynthesis.speak(u);
  };
  say(0);
}

async function loadScenario(id: string) {
  const info = S.scenarios.find((s) => s.id === id)!;
  // Scenarios built in Scenario Studio have no local definition: their population comes from the server.
  const def = SCENARIOS.find((s) => s.id === id) ?? (info.crowd ? ({ ...info, crowd: info.crowd, schemaDoc: info.studio?.schemaDoc ?? '', ctxDoc: '', outcomeDoc: '', versionFiles: [], golden: [], impact: genericImpact(info.studio?.money ?? null), dynamic: true } as ScenarioDef) : undefined);
  if (!def) throw new Error(`scenario ${id} has no client definition`);
  S.execRun?.cancel(); S.execRun = null; S.revealed = null; S.opinion = null; S.cross = null;
  $('exec').className = ''; $('exec').innerHTML = '';
  S.loadingScenario = true;
  S.info = info; S.def = def;
  S.compiled = {}; S.baseline = {}; S.cachedCrossModels = []; S.selected = null; S.view = info.smog ? 'B' : 'delta'; S.gapModel = null; S.showGap = false; S.tab = null; S.kernel = [];
  S.swarm = { workers: {}, groups: {}, lead: 'wait', leadModel: '', workerModel: '', result: null, reactions: {} };
  S.ctx = Object.fromEntries(info.controls.map((c) => [c.key, c.default]));
  clearBubbles();
  render();
  const geo = await loadGeo(info);
  S.geo = geo;
  S.scene?.dispose();
  $('scene').innerHTML = '';
  const wards: SceneWard[] = geo.wards.map((w) => ({ id: w.id, name: w.name, district: w.district, rings: w.rings }));
  S.scene = createCityScene($('scene'), { wards, boundary: geo.boundary, beacons: info.personas.map((p) => ({ id: p.id, lon: p.lon, lat: p.lat, label: p.name })) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const scx = S.scene as any;
  scx.setCrowd?.(def.crowd.map((p) => ({ lon: p.lon, lat: p.lat })));
  scx.onFrame?.(placeBubbles);
  // which crowd members sit near each ward, for ward heights
  const sig = geo.sigma, cut2 = (sig * 2.6) ** 2;
  S.kernel = geo.wards.map((w) => {
    const idx: number[] = [], wt: number[] = [];
    let sum = 0;
    def.crowd.forEach((p, i) => {
      const dx = (p.lon - w.cx) * geo.cosLat, dy = p.lat - w.cy, d2 = dx * dx + dy * dy;
      if (d2 < cut2) { const k = Math.exp(-d2 / (2 * sig * sig)); idx.push(i); wt.push(k); sum += k; }
    });
    return { idx: Uint16Array.from(idx), w: Float32Array.from(wt), sum };
  });
  S.scene.onPickBeacon((pid) => { if (pid) pick(pid); });
  S.scene.onHoverBeacon((pid, at) => {
    const tip = $('tip');
    const p = pid ? info.personas.find((x) => x.id === pid) : null;
    if (!p || !at) { tip.style.display = 'none'; return; }
    const o = outcomeOf(S.compiled[currentVersion()], p.id);
    tip.innerHTML = `<b>${esc(p.name)}</b> · ${esc(p.occupation)}<br><span class="mute">${esc(p.locality)}</span>${o ? ` · <span class="badge ${o.status}">${o.status}</span>` : ''}`;
    tip.style.display = 'block'; tip.style.left = `${at.x + 14}px`; tip.style.top = `${at.y + 14}px`;
  });
  { const n = def.crowd.length; const idx = def.crowd.map((_p, i) => i).sort((x, y) => def.crowd[x].lon - def.crowd[y].lon); S.order = new Float32Array(n); idx.forEach((ci, r) => { S.order[ci] = r / n; }); }
  S.loadingScenario = false;
  S.busy = { compile: false, swarm: false, gap: false, patch: false, opinion: false, cross: false, studio: false };
  paintScene(); render();
  // Preload any saved baseline compiles so the "Other models" scoreboard populates immediately.
  fetch(`/api/baselines/${encodeURIComponent(id)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (!d || S.info?.id !== id) return;
      S.baseline = d.baselines ?? {};
      S.cachedCrossModels = d.cachedCrossModels ?? [];
      if (!S.gapModel) {
        const firstBad = S.models.baselines.find((m) => S.baseline[m]?.B && Object.values(S.baseline[m]).some((c) => c.golden && c.golden.passed < c.golden.total));
        S.gapModel = firstBad ?? S.models.baselines.find((m) => S.baseline[m]?.B) ?? null;
      }
      render();
    })
    .catch(() => {});
  if (new URLSearchParams(location.search).has('auto')) void runAll();
}

async function boot() {
  const r = await (await fetch('/api/scenarios')).json();
  S.scenarios = r.scenarios; S.models = r.models; S.noLive = !!r.noLive;
  await loadScenario(S.scenarios[0].id);
}
boot().catch((e) => { document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;inset:auto 12px 12px;z-index:99;color:#ff8b97">${esc(e.stack ?? e)}</pre>`); });
