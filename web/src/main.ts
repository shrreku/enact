import type { Compiled, CompileEvent, Impact, Outcome, OutcomeStatus, Persona, ScenarioInfo, SwarmEvent, SwarmResult } from '../../shared/types';
import { SCENARIOS, type ScenarioDef } from '../../shared/scenarios/index';
import { createCityScene, type BeaconState, type CityScene, type SceneWard, type WardValue } from './scene';
import { loadGeo, type Geo } from './geo';
import type { OpinionEvent, OpinionModel } from '../../shared/opinion-types';
import type { CrossCheckEvent, CrossCheckResult, StudioEvent, StudioRequest } from '../../shared/studio-types';
import { genericImpact } from '../../shared/scenarios/generic';
import { runExecution, runOpinionExecution, highlightLine, type Check } from './exec';
import type { AskEvent, GroupEvent, GroupLine, PollEvent, PollResult } from '../../shared/talk-types';
import { amendedText } from '../../shared/amend';
import { openShare, type ShareSpec } from './share';
import { runSandboxed } from './local/sandbox';
import { startAnalytics, view } from './analytics';

// Optional scenarios register themselves on import.
import.meta.glob('../../shared/scenarios/*.ts', { eager: true });

type View = 'A' | 'B' | 'C' | 'delta' | 'opinion' | 'poll';
type Tab = 'me' | 'resident' | 'rule' | 'code' | 'doc' | 'law' | 'impact' | 'sectors' | 'income' | 'places' | 'flow' | 'spread' | 'voices' | 'behaviour' | 'loopholes' | 'townhall' | 'group' | 'answers' | 'change' | 'trust';
interface ChatMsg { q: string; a: string; model?: string; cached?: boolean; pending?: boolean; err?: boolean }
interface WorkerState { state: 'wait' | 'run' | 'done' | 'err'; n: number; ms?: number }

const S = {
  scenarios: [] as ScenarioInfo[],
  models: { lead: '', worker: '', live: '', baselines: [] as string[] },
  noLive: false,
  loadingScenario: false,
  started: false,
  home: true, // the gallery of examples; closes once a visitor opens one
  examples: { changes: [] as { text: string; saved: boolean }[], polls: [] as string[], asks: [] as { personaId: string; question: string }[], groups: [] as { sector: string; personaIds: string[]; question: string }[] },
  group: null as { sector: string; question: string; ids: string[]; lines: GroupLine[]; model: string; cached: boolean; running: boolean; err: string } | null, // a sector talking a question over
  groupSector: null as string | null,
  cmd: '', // the 'ask the city' box
  cmdOpen: false,
  intentOver: null as Intent['kind'] | null, // the visitor picked who to ask instead of letting the box guess
  story: -1, // step of the optional guided tour, -1 when off
  stripMode: 'insights' as 'insights' | 'people' | 'min',
  hiddenCards: new Set<string>(),
  backTab: null as Tab | null, // where a resident or rule was opened from
  poll: null as (PollResult & { running?: boolean }) | null, // one question put to every named resident
  chat: {} as Record<string, ChatMsg[]>, // conversations with single residents, by persona id
  chatScroll: false,
  focus: null as { key: CutKey; label: string } | null, // one group isolated on the map
  pollErr: '',
  docVer: 'B',
  ruleVer: 'B',
  studio: { stage: '' as '' | 'design' | 'population' | 'compile' | 'run', fields: [] as string[], title: '' },
  cachedCrossModels: [] as string[],
  info: null as ScenarioInfo | null,
  def: null as ScenarioDef | null,
  geo: null as Geo | null,
  scene: null as CityScene | null,
  compiled: {} as Record<string, Compiled>, // by version id, lead model
  leadSet: {} as Record<string, Compiled>, // the lead's own A/B compile, kept for the scoreboard after a version C replaces S.compiled
  baseline: {} as Record<string, Record<string, Compiled>>, // model -> version id
  view: 'B' as View,
  ctx: {} as Record<string, string | number>,
  selected: null as string | null,
  tab: null as Tab | null,
  kernel: [] as { idx: Uint16Array; w: Float32Array; sum: number }[],
  wardScale: [] as number[], // big rural wards rise less, so a few of them do not wall off the city
  bubbles: [] as { lon: number; lat: number; el: HTMLElement; until: number }[],
  focusRule: null as string | null,
  showCode: false,
  busy: { compile: false, swarm: false, gap: false, patch: false, opinion: false, cross: false, studio: false, poll: false, ask: false },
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
  consoleKind: 'code' as 'code' | 'text',
  order: new Float32Array(0),
  consoleText: '',
  me: null as MeState | null, // the visitor's own profile, run through the same compiled law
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
/** A and B come from the first compile. A version C is compiled together with fresh copies of A and B as one program, and those copies are only used to compare B with C. */
const cv = (v: string, other: string): Compiled | undefined => (v === 'C' || other === 'C' ? S.compiled[v] : S.leadSet[v] ?? S.compiled[v]);
const differs = (a?: Outcome, b?: Outcome) => !!a && !!b && (a.status !== b.status || JSON.stringify(a.flags) !== JSON.stringify(b.flags) || JSON.stringify(a.amounts) !== JSON.stringify(b.amounts));
/** The two versions being compared: the official before/after, or after vs after + amendment. */
function versionPair(): [string, string] {
  return S.compiled.C && S.view === 'C' ? ['B', 'C'] : ['A', 'B'];
}
const isDelta = () => S.view === 'delta' || S.view === 'C';
const hidden = (i: number) => !!S.revealed && !S.revealed[i];
/** Not yet reached by a running law; the opinion playback does not hide legal outcomes. */
const lawHidden = (i: number) => S.view !== 'opinion' && hidden(i);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function currentVersion(): string {
  return S.view === 'delta' || S.view === 'opinion' || S.view === 'poll' ? 'B' : S.view;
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
  const c = cv(cur, base), a = cv(base, cur);
  return people.map((p, i) => {
    const o = get(c, p, i), oa = get(a, p, i);
    const im = impactOf(p, o), ia = impactOf(p, oa);
    const dPain = im && ia ? im.pain - ia.pain : 0;
    const dm = im && ia ? im.moneyINR - ia.moneyINR : 0;
    // a change that moves no money, no burden and no status (a flag only) does not make anyone better or worse off
    const changed = differs(oa, o) && (dm !== 0 || Math.abs(dPain) > 1e-6 || oa!.status !== o!.status);
    // where money changes, its direction decides; otherwise a harsher status or a new obligation counts as worse
    const worse = changed && !!im && !!ia && (dm !== 0 ? dm < 0 : dPain > 1e-6 || (dPain === 0 && o!.status !== 'unaffected' && oa!.status === 'unaffected'));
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
  const a = cv(S.view === 'C' ? 'B' : 'A', S.view === 'C' ? 'C' : 'B');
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
  const lead = S.leadSet[v] ?? S.compiled[v];
  if (!base || !lead) return out;
  for (const p of S.info!.personas) if (differs(outcomeOf(base, p.id), outcomeOf(lead, p.id))) out.add(p.id);
  return out;
}

const DIM = '#94a0b4';
const PENDING = '#dfe4ec'; // not reached by the running program yet
const OP_COLOR: Record<string, string> = { s: '#34d399', m: '#f5b83d', o: '#ff4d5e' };
const POLL_COLOR: Record<string, string> = { yes: '#34d399', unsure: '#f5b83d', no: '#ff4d5e' };
function paintScene() {
  const sc = S.scene;
  if (!sc || !S.info || !S.geo || !S.def) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const scx = sc as any;
  const delta = isDelta();
  const gaps = gapSet();

  // one group isolated from the 'hit hardest' chart: everyone else fades
  const fc = S.focus;
  const inFocus = fc ? (p: Persona) => CUT[fc.key].key(p) === fc.label : null;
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
    if (S.view === 'poll') { const a = S.poll?.answers[p.id]; b = a ? { color: POLL_COLOR[a.answer], intensity: 1, pulse: a.answer === 'yes' } : { color: '#94a0b4', intensity: 0.12 }; }
    if (gaps.has(p.id)) b = { ...b, intensity: Math.max(0.8, b.intensity), ring: '#0f766e' };
    if (inFocus && !inFocus(p)) b = { color: '#c3cad6', intensity: 0.06 };
    beacons[p.id] = b;
  });
  sc.setBeaconStates(beacons, 700);

  // the crowd: colour by outcome, and it drives ward height
  const cr = crowdRows();
  const op = S.view === 'opinion' && S.opinion ? S.opinion.crowd : null;
  const quiet = S.view === 'poll'; // the answers are on the named residents; the crowd steps back
  const colors = quiet ? cr.map(() => '#d3d9e3') : op
    ? cr.map((_r, i) => (hidden(i) ? PENDING : OP_COLOR[op.stance[i]] ?? DIM))
    : cr.map((r, i) => !r.o ? DIM : hidden(i) ? PENDING : delta ? (r.changed ? (r.worse ? '#ff4d5e' : '#34d399') : DIM) : r.o.status === 'unaffected' ? DIM : STATUS_COLOR[r.o.status]);
  if (inFocus) S.def.crowd.forEach((p, i) => { if (!inFocus(p)) colors[i] = '#e4e8ef'; });
  scx.setCrowdColors?.(colors, S.revealed ? 260 : 700);
  const val0 = quiet ? cr.map(() => 0) : op
    ? cr.map((_r, i) => (hidden(i) ? 0 : op.stance[i] === 'o' ? 1 : op.stance[i] === 's' ? -1 : 0))
    : cr.map((r, i) => !r.im || hidden(i) ? 0 : delta ? (r.changed ? (r.worse ? 1 : -1) : 0) : r.im.pain);
  const val = inFocus ? val0.map((v, i) => (inFocus(S.def!.crowd[i]) ? v : 0)) : val0;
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
    const hs = op ? 0.16 : rel ? (flat ? 0.26 : 0.5) : 0.42, cs = op ? 0.45 : rel ? 0.8 : 0.62;
    wards[w.id] = { height: 0.03 + t * hs * (S.wardScale[wi] ?? 1), color: h >= 0 ? mix('#eef1f6', '#ff4d5e', Math.min(1, t * cs)) : mix('#eef1f6', '#2fbf8a', Math.min(1, t * cs)) };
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


// ───────── rendering ─────────

function render() {
  renderHome(); renderTop(); renderStrip(); renderMapTools(); renderDrawer(); renderConsole(); renderStory();
  placeInset();
  if (!S.home && S.info) view(`/law/${S.info.id}${S.tab ? `/${S.tab}` : ''}`);
}
/** Centre the map in the space the floating bars and the side panel leave free. */
function placeInset() {
  if (S.home) { S.scene?.setInset?.(0, 0); return; }
  const top = document.querySelector('#top.show')?.getBoundingClientRect().bottom ?? 0;
  const st = document.querySelector('#strip.show')?.getBoundingClientRect();
  const bottom = st && st.height ? window.innerHeight - st.top : 0;
  const dr = document.querySelector('#drawer.open .sheet')?.getBoundingClientRect();
  const sheet = !!dr && dr.width > window.innerWidth - 40; // phones: the drawer is a bottom sheet
  const right = dr && dr.width && !sheet ? window.innerWidth - dr.left : 0;
  const under = sheet ? window.innerHeight - dr!.top : bottom;
  const root = document.documentElement.style;
  if (top) root.setProperty('--toph', `${Math.round(top)}px`);
  root.setProperty('--striph', `${Math.round(bottom || 0)}px`);
  S.scene?.setInset?.(-right / 2, (top - under) / 2);
}

const verLabel = (id: string) => id === 'C' ? S.cLabel : S.info!.versions.find((v) => v.id === id)?.label ?? id;
const popWord = () => (S.info?.id === 'india-budget' ? 'taxpayers' : 'residents');
const placeName = () => (S.info?.place === 'Delhi' ? 'Delhi-NCR' : S.info?.place ?? '');
const unitName = () => /india/.test(S.info!.geo.file) ? 'state' : 'district';
const pct = (a: number, b: number) => b ? `${Math.round((a / b) * 100)}%` : '—';
const first = (name: string) => name.split(' ')[0];
const LOGO = `<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#0b1324"/><path d="M7.5 12.2 16 7.2l8.5 5z" fill="#5eead4"/><path d="M10 14.6v7M16 14.6v7M22 14.6v7" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><path d="M7.5 24.6h17" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>`;
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
const CHEV = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
const SPARK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>';
/** A small tag saying how fast an action is: instant from a saved run, or a live model call. */
const speed = (saved: boolean, live = '~40 s') => saved ? `<span class="spd saved">instant</span>` : STATIC && S.noLive ? `<span class="spd key">${KEYICON}your key</span>` : `<span class="spd live">${SPARK}live · ${live}</span>`;

// ── static site: saved runs replay for everyone, and a visitor's own key runs anything new from their browser ──
const STATIC = !!import.meta.env.VITE_STATIC;
const keyIcon = (n = 11) => `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/></svg>`;
const KEYICON = keyIcon();
let localApi: typeof import('./local/index') | null = null;

async function refreshLive() {
  const r = await (await fetch('/api/scenarios')).json();
  S.models = r.models; S.noLive = !!r.noLive;
  await refreshExamples();
  render();
}

function openKey(reason = '') {
  if (!localApi) return;
  const api = localApi;
  document.getElementById('modal')?.remove();
  const m = document.createElement('div');
  m.id = 'modal';
  document.body.appendChild(m);
  const cur = api.storedKey();
  const remembered = (() => { try { return !!localStorage.getItem('enact.key'); } catch { return false; } })();
  m.innerHTML = `<div class="glass mcard kcard"><div class="mhd"><h2>${keyIcon(18)} Run it live with your own key</h2><button class="x" id="kx" aria-label="Close">×</button></div>
    ${reason ? `<p class="kreason">${esc(reason)}</p>` : ''}
    <p class="hint">Everything marked <span class="spd saved">instant</span> replays for free. New questions, changes to the law and your own documents call a model, using an <b>Anthropic</b> key (<code>sk-ant-…</code>, runs Claude) or an <b>OpenAI</b> key.</p>
    <form id="kform"><input id="kin" type="password" autocomplete="off" spellcheck="false" placeholder="${cur ? `${esc(api.keyProvider(cur)!)} key saved · paste a new one to replace it` : 'sk-ant-… or sk-…'}" />
    <label class="kchk"><input type="checkbox" id="krem" ${remembered ? 'checked' : ''}/> Remember on this device</label>
    <ul class="kfacts"><li>The key stays in this browser${remembered ? '' : ' for this tab only'} and is sent only to the model provider. There is no Enact server.</li><li>Code the model writes runs in an isolated worker that cannot see the key or the page.</li><li>Calls are billed to your own account. A question is a few short calls; reading a new law is one long one.</li></ul>
    <div class="mrow end">${cur ? '<button type="button" id="kdel">Remove key</button>' : ''}<button type="button" id="kcancel">Cancel</button><button class="primary" id="kgo">Save key</button></div></form></div>`;
  const close = () => m.remove();
  const inp = m.querySelector('#kin') as HTMLInputElement;
  inp.focus();
  (m.querySelector('#kx') as HTMLButtonElement).onclick = close;
  (m.querySelector('#kcancel') as HTMLButtonElement).onclick = close;
  m.onclick = (e) => { if (e.target === m) close(); };
  const del = m.querySelector('#kdel') as HTMLButtonElement | null;
  if (del) del.onclick = () => { api.setKey(null); close(); void refreshLive(); };
  (m.querySelector('#kform') as HTMLFormElement).onsubmit = (e) => {
    e.preventDefault();
    const k = inp.value.trim();
    const rem = (m.querySelector('#krem') as HTMLInputElement).checked;
    if (!k && cur) { api.setKey(cur, rem); close(); void refreshLive(); return; }
    if (!/^sk-[A-Za-z0-9_-]{20,}$/.test(k)) { inp.classList.add('bad'); inp.value = ''; inp.placeholder = 'That does not look like an API key (sk-…)'; return; }
    api.setKey(k, rem); close(); void refreshLive();
  };
}
const tile = (v: string, l: string, cls = '') => `<div class="tile"><b class="${cls}">${v}</b><small>${l}</small></div>`;

/** What each example is for, in the visitor's words. Studio scenarios fall back to their own blurb. */
const QUESTIONS: Record<string, { q: string; note: string }> = {
  'delhi-grap': { q: 'Who loses their livelihood when Delhi’s smog rules tighten?', note: 'Air-emergency rules (GRAP), the Nov 2025 and Sep 2026 revisions' },
  'india-budget': { q: 'Who pays less income tax under Budget 2025?', note: 'Personal income tax, the July 2024 and February 2025 budgets' },
};
/** Examples built in Scenario Studio from official documents on file, matched by title; the order is the gallery's. */
const STUDIO_Q: [RegExp, { q: string; note: string }][] = [
  [/GST/i, { q: 'Who saves, and who pays more, under GST 2.0?', note: '56th GST Council rate changes, Sept 2025' }],
  [/Labour Codes/i, { q: 'Which workers gain under the new Labour Codes?', note: 'Four Labour Codes, in force 21 Nov 2025' }],
  [/odd-even/i, { q: 'Whose car stays home under odd-even?', note: 'Delhi road-rationing order, April 2016' }],
  [/Electric Vehicles/i, { q: 'Who gets an EV subsidy under Delhi’s 2026 policy?', note: 'Delhi EV Policy 2020 vs 2026' }],
  [/gaming/i, { q: 'Who loses money when real-money gaming is banned?', note: 'Online Gaming Bill 2025, as passed' }],
  [/Unified Pension/i, { q: 'Who gets a guaranteed pension under UPS?', note: 'Cabinet decision, Aug 2024' }],
  [/RAM G|rural jobs/i, { q: 'What does 125 days of rural work mean for a village household?', note: 'VB-G RAM G Act, replacing MGNREGA' }],
  [/PM-KISAN/i, { q: 'Which farmers get ₹6,000 a year?', note: 'PM-KISAN guidelines, 2018 vs 2020' }],
  [/end-of-life/i, { q: 'Whose old vehicle gets refused fuel?', note: 'Two CAQM directions on end-of-life vehicles' }],
];
const studioQ = (s: ScenarioInfo) => STUDIO_Q.find(([re]) => re.test(s.title));
const questionOf = (s: ScenarioInfo) => QUESTIONS[s.id] ?? studioQ(s)?.[1] ?? { q: s.blurb || s.title, note: s.studio ? 'Built from an uploaded document' : '' };
const galleryOrder = (s: ScenarioInfo) => (QUESTIONS[s.id] ? Object.keys(QUESTIONS).indexOf(s.id) : 10 + (studioQ(s) ? STUDIO_Q.indexOf(studioQ(s)!) : 50));
interface GalleryLaw { id: string; n: number; worse: number; better: number; money: number; moneyUnit: string; medianMoney: number; topGroup: { label: string; share: number } | null; rules: number; quotes: [number, number]; stance: { support: number; mixed: number; oppose: number } | null; headline: string; loopholes: { title: string; severity: string; clauseGap: string; mechanism: string; n: number; who: { id: string; name: string; occupation: string; said: string } | null }[] }
let galleryLaws: GalleryLaw[] = [];
const niceTitle = (s: ScenarioInfo) => s.title.replace(/^[^·]*·\s*/, '');

// ── home: a gallery of examples, plus your own document ──

function renderHome() {
  const el = $('home');
  if (!S.home) { el.className = ''; el.innerHTML = ''; return; }
  el.className = 'show';
  const steps: [string, string][] = [
    ['Law → code', 'Every rule is quoted from the official text and checked'],
    ['Run on a population', 'Thousands of synthetic residents, executed, not guessed'],
    ['Hear from them', 'AI residents explain what they will do, and the loopholes'],
    ['Try it on yourself', 'Describe yourself and the same law runs on you'],
  ];
  const gl = new Map(galleryLaws.map((g) => [g.id, g]));
  const list = [...S.scenarios].sort((a, b) => galleryOrder(a) - galleryOrder(b));
  const card = (s: ScenarioInfo) => {
    const q = questionOf(s), g = gl.get(s.id);
    const n = g?.n ?? s.crowd?.length ?? SCENARIOS.find((x) => x.id === s.id)?.crowd.length ?? 0;
    const stat = g ? `<span class="exstat"><span class="exbar"><i class="w" style="width:${(g.worse / g.n) * 100}%"></i><i class="b" style="width:${(g.better / g.n) * 100}%"></i></span><span>${g.worse ? `<b class="bad">${g.worse.toLocaleString()}</b> worse` : ''}${g.worse && g.better ? ' · ' : ''}${g.better ? `<b class="ok">${g.better.toLocaleString()}</b> better` : ''}${!g.worse && !g.better ? 'no one changes' : ''}${g.loopholes.length ? ` · ${g.loopholes.length} loopholes` : ''}</span></span>` : '';
    return `<div class="ex" data-open="${esc(s.id)}" role="button" tabindex="0"><span class="exp">${esc(s.place === 'Delhi' ? 'Delhi-NCR' : s.place)}</span>
      <b>${esc(q.q)}</b><span class="exn">${esc(niceTitle(s))}</span><span class="exm">${esc(q.note)}${n ? ` · ${n.toLocaleString()} synthetic ${s.id === 'india-budget' ? 'taxpayers' : 'residents'}` : ''}</span>
      ${stat}<span class="exgo"><span>Open and run →</span><button class="exme" data-me="${esc(s.id)}">What it means for me</button></span></div>`;
  };
  // compare: each law's reach on its own population, worse to the left, better to the right
  const rows = list.map((s) => ({ s, g: gl.get(s.id) })).filter((x) => x.g) as { s: ScenarioInfo; g: GalleryLaw }[];
  const maxShare = Math.max(0.05, ...rows.map(({ g }) => Math.max(g.worse, g.better) / g.n));
  const cmp = rows.length >= 2 ? `<h2>Compare the laws</h2><p class="h2sub">Each law run on its own synthetic population. Bars are the share of people it leaves worse or better off.</p>
    <div class="lawcmp"><div class="lch"><span>Law</span><span class="c">worse off ← → better off</span><span>Typical change</span><span>Interviews</span><span>Loopholes</span></div>
    ${rows.map(({ s, g }) => {
      const st = g.stance, tot = st ? st.support + st.mixed + st.oppose : 0;
      return `<button class="lcr" data-open="${esc(s.id)}"><span class="lcn"><b>${esc(niceTitle(s))}</b><small>${esc(s.place === 'Delhi' ? 'Delhi-NCR' : s.place)} · ${g.n.toLocaleString()} people</small></span>
        <span class="lcd"><span class="l"><em>${g.worse ? pctTxt(g.worse / g.n) : ''}</em>${g.worse ? `<i style="width:${((g.worse / g.n) / maxShare) * 82}%"></i>` : ''}</span><span class="r">${g.better ? `<i style="width:${((g.better / g.n) / maxShare) * 82}%"></i>` : ''}<em>${g.better ? pctTxt(g.better / g.n) : ''}</em></span></span>
        <span class="lcm ${g.medianMoney < 0 ? 'bad' : g.medianMoney > 0 ? 'ok' : ''}">${g.medianMoney ? `${inr(g.medianMoney)} <small>${esc(g.moneyUnit.trim())}</small>` : `<small title="${esc(g.topGroup ? pretty(g.topGroup.label) : '')}">${g.topGroup ? `mostly ${esc(pretty(g.topGroup.label).toLowerCase())}` : '—'}</small>`}</span>
        <span class="lcs">${tot ? `<span class="popbar mini st"><i class="b" style="width:${(st!.support / tot) * 100}%"></i><i class="a" style="width:${(st!.mixed / tot) * 100}%"></i><i class="w" style="width:${(st!.oppose / tot) * 100}%"></i></span><small>${pct(st!.support, tot)} support · ${pct(st!.oppose, tot)} oppose</small>` : '<small>not yet</small>'}</span>
        <span class="lcl">${g.loopholes.length ? `<b>${g.loopholes.length}</b>` : '—'}</span></button>`;
    }).join('')}</div>` : '';
  // the loophole wall: the most serious gaps residents found, across every law
  const sev: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const wall = rows.flatMap(({ s, g }) => g.loopholes.slice(0, 3).map((l, i) => ({ s, l, i }))).sort((a, b) => a.i - b.i || (sev[a.l.severity] ?? 3) - (sev[b.l.severity] ?? 3)).slice(0, 12);
  const wallHtml = wall.length ? `<h2>The loophole wall</h2><p class="h2sub">Gaps in the text that AI residents said they would use, found by the lead model from their interviews.</p>
    <div class="lwall">${wall.map(({ s, l }) => `<button class="lw" data-loopopen="${esc(s.id)}"><span class="lwh"><span class="sev ${esc(l.severity)}">${esc(l.severity)}</span><small>${esc(niceTitle(s))}</small></span><b>${esc(l.title)}</b>
      ${l.who ? `<span class="lwq"><span class="lwt">“${esc(l.who.said)}”</span><small>${esc(first(l.who.name))}, ${esc(l.who.occupation.toLowerCase())}</small></span>` : `<span class="lwq"><span class="lwt">${esc(l.mechanism)}</span></span>`}
      <span class="lwg">gap in ${esc(l.clauseGap)}</span></button>`).join('')}</div>` : '';
  el.innerHTML = `<div class="hin">
    <div class="hrow"><div class="brand">${LOGO}Enact</div><span class="award"><img src="/anthropic.svg" alt="Anthropic" />Breakthrough prize · Claude Build Day, New Delhi</span></div>
    <h1>Compile a law. Run it on a city. Before it is passed.</h1>
    <p class="lede">Enact reads a real government document, turns it into code with every rule quoted from the source, runs it on thousands of synthetic people, and lets you ask them what they will do.</p>
    <ol class="how">${steps.map(([tt, d], i) => `<li><em>${i + 1}</em><b>${tt}</b><span>${d}</span></li>`).join('')}</ol>
    <h2>Pick an example</h2>
    <div class="exs">${list.map(card).join('')}
      <div class="ex up" id="homeup" role="button" tabindex="0"><span class="exp">Your document</span><b>What would your policy do?</b><span class="exn">Upload a PDF or paste the text</span><span class="exm">The model designs a population for it, compiles it and runs it · live, about 3 minutes</span><span class="exgo"><span>Upload a policy →</span></span></div>
    </div>
    ${cmp}
    ${wallHtml}
    <p class="fine">Residents and their reactions are synthetic. Legal outcomes come from executing the compiled law; rupee figures from a fixed cost model; opinions from AI role-play, scored on interviews it never saw. Documents are official texts, linked from each example.</p>
  </div>`;
  const act = (b: HTMLElement, f: () => void) => { b.onclick = (e) => { e.stopPropagation(); f(); }; b.onkeydown = (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === b) { e.preventDefault(); f(); } }; };
  el.querySelectorAll<HTMLElement>('[data-open]').forEach((b) => act(b, () => void openExample(b.dataset.open!)));
  el.querySelectorAll<HTMLElement>('[data-me]').forEach((b) => act(b, () => void openExampleTab(b.dataset.me!, 'me')));
  el.querySelectorAll<HTMLElement>('[data-loopopen]').forEach((b) => act(b, () => void openExampleTab(b.dataset.loopopen!, 'loopholes')));
  act($('homeup'), () => { view('/upload'); openDoc('new'); });
}

/** Open an example and go straight to one panel, running whatever that panel needs first. */
async function openExampleTab(id: string, tab: Tab) {
  await openExample(id);
  if (!S.compiled.B || S.info?.id !== id) return;
  if (['voices', 'behaviour', 'loopholes', 'townhall'].includes(tab) && !S.swarm.result) await runSwarm(false);
  openTab(tab, false);
}

// ── analysis: one pass over the crowd, shared by every card and chart ──

/** Change between two versions over the whole crowd, skipping anyone the running program has not reached yet. */
function delta(va: string, vb: string) {
  const g = agg(va, vb);
  return g ? { worse: g.worse, better: g.better, money: g.money, n: g.seen, changed: g.worse + g.better } : { worse: 0, better: 0, money: 0, n: 0, changed: 0 };
}

interface Agg { key: string; n: number; seen: number; worse: number; better: number; money: number; ch: Uint8Array; dm: Float64Array; sa: string[]; sb: string[] }
const aggMemo = new Map<string, Agg>();
function agg(va = 'A', vb = 'B'): Agg | null {
  const a = cv(va, vb), b = cv(vb, va);
  if (!a || !b || !S.def || !S.info) return null;
  // the opinion model's playback reveals the crowd too, but the legal outcomes are already known by then
  const lawRun = !!S.revealed && S.view !== 'opinion';
  const hid = (i: number) => lawRun && hidden(i);
  const seenN = lawRun ? S.revealed!.reduce((s, v) => s + v, 0) : -1;
  const key = `${S.info.id}|${ctxKey()}|${va}${vb}|${a.key}|${b.key}|${seenN}`;
  const hit = aggMemo.get(key);
  if (hit) return hit;
  const crowd = S.def.crowd, n = crowd.length;
  const ch = new Uint8Array(n), dm = new Float64Array(n), sa: string[] = new Array(n), sb: string[] = new Array(n);
  let worse = 0, better = 0, money = 0, seen = 0;
  rows(crowd, (c, _p, i) => crowdOutcome(c, i), vb, va).forEach((r, i) => {
    const oa = crowdOutcome(a, i);
    sa[i] = oa?.status ?? ''; sb[i] = r.o?.status ?? '';
    if (hid(i)) return;
    seen++;
    const ia = impactOf(crowd[i], oa);
    if (r.im && ia) { dm[i] = r.im.moneyINR - ia.moneyINR; money += dm[i]; }
    if (r.changed) { if (r.worse) { worse++; ch[i] = 1; } else { better++; ch[i] = 2; } }
  });
  const out = { key, n, seen, worse, better, money, ch, dm, sa, sb };
  if (aggMemo.size > 6) aggMemo.clear();
  aggMemo.set(key, out);
  return out;
}

interface Grp { label: string; n: number; worse: number; better: number; money: number; income: number }
function groupBy(g: Agg, key: (p: Persona) => string): Grp[] {
  const m = new Map<string, Grp>();
  S.def!.crowd.forEach((p, i) => {
    const k = key(p);
    const e = m.get(k) ?? { label: k, n: 0, worse: 0, better: 0, money: 0, income: 0 };
    e.n++; e.income += p.monthlyIncomeINR;
    if (g.ch[i] === 1) e.worse++; else if (g.ch[i] === 2) e.better++;
    e.money += g.dm[i];
    m.set(k, e);
  });
  return [...m.values()];
}
const shareOf = (x: Grp) => (x.worse + x.better) / Math.max(1, x.n);

const SECTOR_NAMES: Record<string, string> = { construction: 'Construction', logistics: 'Logistics & freight', retail: 'Shops & retail', it_services: 'Office & IT', government: 'Government', education: 'Schools', healthcare: 'Healthcare', manufacturing: 'Factories', street_vending: 'Street vending', domestic_work: 'Domestic work', transport: 'Taxis & autos', student: 'Students', retired: 'Retired', gig_delivery: 'Gig delivery' };
let sectorMemo: { id: string; map: Map<string, string> } | null = null;
/** Snake-case category labels written by a population generator, as words. */
const pretty = (x: unknown) => cap1(String(x ?? '').replace(/_/g, ' ').trim());
// a model-designed population has 12 to 20 archetypes by design: those are its sectors
const rawSector = (p: Persona) => (typeof p.sector === 'string' && p.sector ? SECTOR_NAMES[p.sector] ?? cap1(human(p.sector)) : S.info?.studio && p.archetype ? pretty(p.archetype) : cap1(p.occupation));
/** The economy in a dozen sectors: the scenario's own sector field when it has one, otherwise occupations with the long tail folded into "Other". */
function sectorOf(p: Persona): string {
  if (sectorMemo?.id !== S.info!.id) {
    const c = new Map<string, number>();
    for (const q of S.def!.crowd) c.set(rawSector(q), (c.get(rawSector(q)) ?? 0) + 1);
    const keep = new Set([...c].sort((x, y) => y[1] - x[1]).slice(0, 14).map(([k]) => k));
    sectorMemo = { id: S.info!.id, map: new Map([...c.keys()].map((k) => [k, keep.has(k) ? k : 'Other'])) };
  }
  const r = rawSector(p);
  return sectorMemo.map.get(r) ?? r;
}

let bandMemo: { id: string; cuts: number[] } | null = null;
const fmtK = (v: number) => (v >= 1e5 ? `₹${(v / 1e5).toFixed(1).replace(/\.0$/, '')}L` : `₹${Math.round(v / 1000)}k`);
/** Income fifths of this population, so "the poorest" means the same share of people everywhere. */
function bandIdx(p: Persona): number {
  if (bandMemo?.id !== S.info!.id) {
    const xs = S.def!.crowd.map((q) => q.monthlyIncomeINR).sort((x, y) => x - y);
    bandMemo = { id: S.info!.id, cuts: [0.2, 0.4, 0.6, 0.8].map((f) => xs[Math.floor(f * (xs.length - 1))]) };
  }
  const c = bandMemo.cuts;
  return c.filter((x) => p.monthlyIncomeINR >= x).length;
}
function bandLabel(i: number): string {
  const c = bandMemo!.cuts;
  return i === 0 ? `Under ${fmtK(c[0])}` : i === 4 ? `Over ${fmtK(c[3])}` : `${fmtK(c[i - 1])}–${fmtK(c[i])}`;
}
const BAND_NAMES = ['Poorest fifth', 'Lower middle', 'Middle', 'Upper middle', 'Richest fifth'];

type CutKey = 'sector' | 'band' | 'unit' | 'occ';
const CUT: Record<CutKey, { key: (p: Persona) => string }> = {
  sector: { key: sectorOf },
  band: { key: (p) => BAND_NAMES[bandIdx(p)] },
  unit: { key: (p) => p.group.split(' · ')[0] },
  occ: { key: (p) => p.occupation },
};
const cap1 = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const pctTxt = (r: number) => (r > 0 && r < 0.01 ? '<1%' : `${(r * 100).toFixed(r < 0.1 ? 1 : 0).replace(/\.0$/, '')}%`);
const unitWord = () => (S.info?.moneyUnit ?? '').replace(/^\//, '').replace('/', '');
function setFocus(key: CutKey, label: string) {
  S.focus = S.focus?.key === key && S.focus.label === label ? null : { key, label };
  const sc = S.scene as unknown as { setWardOutline?: (ids: string[] | null, c?: string) => void };
  sc.setWardOutline?.(S.focus?.key === 'unit' ? wardsOfGroup(S.focus.label) : null, '#0f766e');
  paintScene(); render();
}

// ── charts ──

const RED = '#e5484d', GREEN = '#0d9f6e', AMBER = '#e3a62f';
function popBar(worse: number, better: number, total: number, words = ['worse off', 'better off']): string {
  const w = (k: number) => (k ? Math.max(1.4, (k / total) * 100) : 0);
  const same = Math.max(0, total - worse - better);
  return `<div class="pop"><div class="popbar"><i class="w" style="width:${w(worse)}%"></i><i class="b" style="width:${w(better)}%"></i></div>
    <div class="poplg"><span><i class="w"></i><b>${worse.toLocaleString()}</b> ${words[0]}</span><span><i class="b"></i><b>${better.toLocaleString()}</b> ${words[1]}</span><span><i></i>${same.toLocaleString()} unchanged</span></div></div>`;
}
const miniPop = (worse: number, better: number, total: number) => `<div class="popbar mini"><i class="w" style="width:${worse ? Math.max(2, (worse / total) * 100) : 0}%"></i><i class="b" style="width:${better ? Math.max(2, (better / total) * 100) : 0}%"></i></div>`;
function stanceBar(s: number, m: number, o: number, words = ['support', 'mixed', 'oppose']): string {
  const t = s + m + o || 1, w = (k: number) => (k ? Math.max(3, (k / t) * 100) : 0);
  return `<div class="pop"><div class="popbar st"><i class="b" style="width:${w(s)}%"></i><i class="a" style="width:${w(m)}%"></i><i class="w" style="width:${w(o)}%"></i></div>
    <div class="poplg"><span><i class="b"></i><b>${s.toLocaleString()}</b> ${words[0]}</span><span><i class="a"></i><b>${m.toLocaleString()}</b> ${words[1]}</span><span><i class="w"></i><b>${o.toLocaleString()}</b> ${words[2]}</span></div></div>`;
}

interface Rect { x: number; y: number; w: number; h: number }
/** Squarified treemap layout (Bruls et al.): rectangles close to square, largest first. */
function squarify(vals: number[], x: number, y: number, w: number, h: number): Rect[] {
  const total = vals.reduce((s, v) => s + v, 0) || 1, scale = (w * h) / total;
  const out: Rect[] = [];
  const worst = (row: number[], side: number) => { const s = row.reduce((a, b) => a + b, 0); return Math.max((side * side * Math.max(...row)) / (s * s), (s * s) / (side * side * Math.min(...row))); };
  let i = 0;
  while (i < vals.length) {
    const side = Math.min(w, h);
    const row = [vals[i] * scale];
    let j = i + 1;
    while (j < vals.length && worst([...row, vals[j] * scale], side) <= worst(row, side)) row.push(vals[j++] * scale);
    const s = row.reduce((a, b) => a + b, 0);
    if (w >= h) { const cw = s / h; let cy = y; for (const v of row) { out.push({ x, y: cy, w: cw, h: v / cw }); cy += v / cw; } x += cw; w -= cw; }
    else { const rh = s / w; let cx = x; for (const v of row) { out.push({ x: cx, y, w: v / rh, h: rh }); cx += v / rh; } y += rh; h -= rh; }
    i = j;
  }
  return out;
}
const tone = (x: Grp, max: number) => { const t = max ? shareOf(x) / max : 0; return { bg: x.worse + x.better ? mix('#eef1f5', x.worse >= x.better ? RED : GREEN, 0.12 + 0.88 * t) : '#eef1f5', dark: t > 0.55 }; };

function sectorGroups(g: Agg): Grp[] { return groupBy(g, sectorOf).sort((a, b) => b.n - a.n); }

/** The economy as a treemap: area = people, colour = share whose outcome changes (red worse, green better). */
function treemap(g: Agg, big: boolean): string {
  const items = sectorGroups(g);
  const max = Math.max(...items.map(shareOf), 0.0001);
  const rects = squarify(items.map((x) => x.n), 0, 0, 100, 100);
  return `<div class="tm ${big ? 'big' : ''}">${items.map((x, k) => {
    const r = rects[k], t = tone(x, max), on = S.focus?.key === 'sector' && S.focus.label === x.label;
    return `<button class="tmc ${t.dark ? 'dk' : ''} ${on ? 'on' : ''}" data-fkey="sector" data-focus="${esc(x.label)}" style="left:${r.x}%;top:${r.y}%;width:${r.w}%;height:${r.h}%;background:${t.bg}" title="${esc(x.label)}: ${pctTxt(shareOf(x))} of ${x.n.toLocaleString()} change">${big && r.w * r.h > 90 ? `<b>${esc(x.label)}</b><small>${pctTxt(shareOf(x))}</small>` : big && r.w * r.h > 30 ? `<small>${esc(x.label)}</small>` : ''}</button>`;
  }).join('')}</div>`;
}

/** Ranked bars for any grouping; click a row to isolate it on the map. */
function rankBars(items: Grp[], key: CutKey, limit: number, showMoney = false): string {
  const max = Math.max(...items.map(shareOf), 0.0001);
  return items.slice(0, limit).map((x) => `<button class="hit ${S.focus?.key === key && S.focus.label === x.label ? 'on' : ''}" data-fkey="${key}" data-focus="${esc(x.label)}"><span class="hl"><b>${esc(cap1(x.label))}</b><small>${(x.worse + x.better).toLocaleString()} of ${x.n.toLocaleString()}${showMoney && x.money ? ` · ${inrK(x.money)}` : ''}</small></span><span class="ht"><i class="${x.worse >= x.better ? 'w' : 'b'}" style="width:${Math.max(3, (shareOf(x) / max) * 100)}%"></i></span><b class="hp">${pctTxt(shareOf(x))}</b></button>`).join('');
}

function bands(g: Agg) {
  const gs = groupBy(g, (p) => String(bandIdx(p))).sort((a, b) => Number(a.label) - Number(b.label));
  return gs.map((x) => ({ ...x, i: Number(x.label), per: x.money / x.n, rel: x.money / Math.max(1, x.income) }));
}
/** Who carries it, measured against income so the unit does not matter, and whether that makes it regressive. */
function burdenLine(g: Agg): { text: string; short: string } {
  const b = bands(g);
  const pk = [...b].sort((x, y) => Math.abs(y.rel) - Math.abs(x.rel))[0];
  if (!pk || !pk.money) return { text: 'Nobody’s money changes at this setting.', short: 'No money change' };
  const loss = g.money < 0, lo = b[0], hi = b[b.length - 1];
  const r1 = Math.abs(lo.rel), r2 = Math.abs(hi.rel);
  const shape = r1 > r2 * 1.3 ? (loss ? ' The cost is regressive: it weighs most on the poor.' : ' The gain is progressive: it helps the poorest most.')
    : r2 > r1 * 1.3 ? (loss ? ' The poorest fifth is largely spared.' : ' Most of the gain goes to the better off.') : ' It falls about evenly across incomes.';
  return { text: `Measured against income, the ${BAND_NAMES[pk.i].toLowerCase()} ${loss ? 'lose' : 'gain'} the most.${shape}`, short: `${BAND_NAMES[pk.i]} ${loss ? 'hit hardest' : 'gain most'}` };
}
function incomeChart(g: Agg, big: boolean): string {
  const b = bands(g);
  const max = Math.max(...b.map((x) => Math.abs(x.per)), 0.0001);
  if (!big) return `<div class="ib">${b.map((x) => `<i class="${x.per < 0 ? 'w' : 'b'}" style="height:${Math.max(4, (Math.abs(x.per) / max) * 100)}%" title="${BAND_NAMES[x.i]}"></i>`).join('')}</div>`;
  return `<div class="incb">${b.map((x) => `<button class="incr ${S.focus?.key === 'band' && S.focus.label === BAND_NAMES[x.i] ? 'on' : ''}" data-fkey="band" data-focus="${BAND_NAMES[x.i]}"><span class="il"><b>${BAND_NAMES[x.i]}</b><small>${bandLabel(x.i)} a month</small></span>
      <span class="div"><i class="${x.per < 0 ? 'w' : 'b'}" style="${x.per < 0 ? 'right:50%' : 'left:50%'};width:${(Math.abs(x.per) / max) * 50}%"></i></span>
      <span class="iv"><b class="${x.per < 0 ? 'bad' : x.per > 0 ? 'ok' : ''}">${x.per ? inr(x.per) : '₹0'}</b><small>${pctTxt(shareOf(x))} affected</small></span></button>`).join('')}</div>`;
}

const STATUS_ORDER: OutcomeStatus[] = ['benefited', 'exempt', 'unaffected', 'restricted', 'prohibited'];
/** Where people move between versions, status to status. */
function sankey(g: Agg, big: boolean): string {
  const W = big ? 420 : 200, H = big ? 250 : 76, nw = big ? 12 : 7, gap = big ? 8 : 4, lx = big ? 96 : 2, rx = W - (big ? 96 : 2) - nw;
  const cnt = (arr: string[]) => { const m: Record<string, number> = {}; arr.forEach((s, i) => { if (s && !lawHidden(i)) m[s] = (m[s] ?? 0) + 1; }); return m; };
  const L = cnt(g.sa), R = cnt(g.sb);
  const ls = STATUS_ORDER.filter((s) => L[s]), rs = STATUS_ORDER.filter((s) => R[s]);
  const tot = Math.max(1, ls.reduce((s, k) => s + L[k], 0));
  const sc = (H - gap * Math.max(ls.length, rs.length)) / tot;
  const place = (keys: string[], m: Record<string, number>) => { let y = 0; const o: Record<string, number> = {}; for (const k of keys) { o[k] = y; y += m[k] * sc + gap; } return o; };
  const ly = place(ls, L), ry = place(rs, R);
  const flows: Record<string, number> = {};
  g.sa.forEach((s, i) => { if (s && g.sb[i] && !lawHidden(i)) flows[`${s}>${g.sb[i]}`] = (flows[`${s}>${g.sb[i]}`] ?? 0) + 1; });
  const lo = { ...ly }, ro = { ...ry };
  const links = Object.entries(flows).sort((a, b) => STATUS_ORDER.indexOf(a[0].split('>')[1] as OutcomeStatus) - STATUS_ORDER.indexOf(b[0].split('>')[1] as OutcomeStatus)).map(([k, v]) => {
    const [s1, s2] = k.split('>'); const h = v * sc;
    const y1 = lo[s1] + h / 2, y2 = ro[s2] + h / 2; lo[s1] += h; ro[s2] += h;
    const x1 = lx + nw, x2 = rx, mx = (x1 + x2) / 2;
    const col = s1 === s2 ? '#cbd3df' : STATUS_COLOR[s2] ?? '#94a3b8';
    return `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" stroke="${col}" stroke-opacity="${s1 === s2 ? 0.45 : 0.6}" stroke-width="${Math.max(1, h)}" fill="none"><title>${v.toLocaleString()}: ${s1} → ${s2}</title></path>`;
  }).join('');
  const nodes = (keys: string[], m: Record<string, number>, y: Record<string, number>, x: number, right: boolean) => keys.map((k) => `<rect x="${x}" y="${y[k]}" width="${nw}" height="${Math.max(1.5, m[k] * sc)}" rx="2" fill="${STATUS_COLOR[k] ?? '#94a3b8'}"/>${big ? `<text x="${right ? x + nw + 6 : x - 6}" y="${y[k] + (m[k] * sc) / 2 + 4}" text-anchor="${right ? 'start' : 'end'}">${cap1(k)} <tspan>${m[k].toLocaleString()}</tspan></text>` : ''}`).join('');
  return `<svg class="sk" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${links}${nodes(ls, L, ly, lx, false)}${nodes(rs, R, ry, rx, true)}</svg>`;
}

/** Distribution of the rupee change per person among those it changes. */
function histogram(g: Agg, big: boolean): string {
  const xs: number[] = [];
  g.dm.forEach((v, i) => { if (v && !lawHidden(i)) xs.push(v); });
  if (!xs.length) return big ? '<p class="hint">No one’s money changes at this setting.</p>' : '<div class="hg empty">no money change</div>';
  xs.sort((a, b) => a - b);
  const lo = Math.min(0, xs[0]), hi = Math.max(0, xs[xs.length - 1]);
  const B = big ? 32 : 18, bw = (hi - lo) / B || 1;
  const bins = new Array(B).fill(0);
  for (const v of xs) bins[Math.min(B - 1, Math.floor((v - lo) / bw))]++;
  const mx = Math.max(...bins);
  const med = xs[Math.floor(xs.length / 2)];
  const z = ((0 - lo) / (hi - lo || 1)) * 100;
  return `<div class="hg ${big ? 'big' : ''}"><div class="bars">${bins.map((c, k) => { const mid = lo + (k + 0.5) * bw; return `<i class="${mid < 0 ? 'w' : 'b'}" style="height:${c ? Math.max(3, (c / mx) * 100) : 0}%" title="${c.toLocaleString()} people: ${inr(lo + k * bw)} to ${inr(lo + (k + 1) * bw)}"></i>`; }).join('')}</div>
    ${big ? `<div class="zero" style="left:${z}%"></div><div class="axis"><span>${inr(lo)}</span><span>${inr(hi)}</span></div><div class="hgstats"><span>Median <b class="${med < 0 ? 'bad' : 'ok'}">${inr(med)}</b></span>${xs[0] < 0 ? `<span>Largest loss <b class="bad">${inr(xs[0])}</b></span>` : ''}${xs[xs.length - 1] > 0 ? `<span>Largest gain <b class="ok">${inr(xs[xs.length - 1])}</b></span>` : ''}<span>${xs.length.toLocaleString()} people</span></div>` : ''}</div>`;
}

const WT: Record<string, { label: string; color: string }> = {
  none: { label: 'Carry on', color: '#94a3b8' },
  compliance: { label: 'Comply, at a cost', color: '#0f766e' },
  substitution: { label: 'Switch: vehicle, route or job', color: '#3b82f6' },
  evasion: { label: 'Evade', color: '#e5484d' },
  protest: { label: 'Protest', color: '#8b5cf6' },
};
function behaviourBar(rs: SwarmResult['reactions'][string][], legend = true): string {
  const c: Record<string, number> = {};
  for (const r of rs) c[r.workaroundType] = (c[r.workaroundType] ?? 0) + 1;
  const t = rs.length || 1;
  const keys = Object.keys(WT).filter((k) => c[k]);
  return `<div class="pop"><div class="popbar st">${keys.map((k) => `<i style="width:${(c[k] / t) * 100}%;background:${WT[k].color}" title="${WT[k].label}: ${c[k]}"></i>`).join('')}</div>${legend ? `<div class="poplg">${keys.map((k) => `<span><i style="background:${WT[k].color}"></i><b>${c[k]}</b> ${WT[k].label.toLowerCase()}</span>`).join('')}</div>` : ''}</div>`;
}

// ── small shared pieces ──

function trustAnswer(): string {
  const cs = Object.values(S.leadSet);
  const gp = cs.reduce((s, c) => s + (c.golden?.passed ?? 0), 0), gt = cs.reduce((s, c) => s + (c.golden?.total ?? 0), 0);
  return gt ? `${gp}/${gt}` : 'no tests';
}
/** What was checked about a compiled law before its numbers are shown, with the real results. */
function lawChecks(cs: Compiled[]): Check[] {
  const rules = new Set(cs.flatMap((c) => c.rules.map((r) => r.id)));
  const qv = new Set(cs.flatMap((c) => c.rules.filter((r) => r.quoteVerified).map((r) => r.id)));
  const gp = cs.reduce((n, c) => n + (c.golden?.passed ?? 0), 0), gt = cs.reduce((n, c) => n + (c.golden?.total ?? 0), 0);
  const errs = cs.reduce((n, c) => n + (c.stats.runtimeErrors ?? 0), 0);
  return [
    { ok: qv.size === rules.size, text: `<b>${qv.size}/${rules.size}</b> rules quote the official text word for word` },
    ...(gt ? [{ ok: gp === gt, text: `<b>${gp}/${gt}</b> hand-written test cases pass` }] : []),
    { ok: !errs, text: errs ? `<b>${errs.toLocaleString()}</b> crashes` : 'No crashes on any resident' },
  ];
}

function trustChips(cs: Compiled[], by = true): string {
  if (!cs.length) return '';
  const c0 = cs[0];
  const rules = new Set(cs.flatMap((c) => c.rules.map((r) => r.id)));
  const qv = new Set(cs.flatMap((c) => c.rules.filter((r) => r.quoteVerified).map((r) => r.id)));
  const gp = cs.reduce((s, c) => s + (c.golden?.passed ?? 0), 0), gt = cs.reduce((s, c) => s + (c.golden?.total ?? 0), 0);
  const errs = cs.reduce((s, c) => s + c.stats.runtimeErrors, 0);
  const ok = (good: boolean, t: string, tip: string) => `<span class="${good ? 'ok' : 'warn'}" title="${esc(tip)}">${good ? CHECK : '!'} ${t}</span>`;
  return `<div class="trust">${ok(qv.size === rules.size, `${qv.size}/${rules.size} quotes verbatim`, 'Each rule carries a quote, found character for character in the source text')}${gt ? ok(gp === gt, `${gp}/${gt} test cases`, 'Hand-written cases whose answer follows directly from the cited clause') : ''}${ok(!errs, errs ? `${errs.toLocaleString()} crashes` : 'no crashes', 'Runtime errors across every resident')}${by ? `<span class="by">by ${esc(short(c0.model))}, ${(c0.stats.ms / 1000).toFixed(0)}s${c0.cached ? ', saved' : ''}</span>` : ''}</div>`;
}
type RuleT = Compiled['rules'][number];
const ruleRow = (r: RuleT, nVer: number) => `<button class="rule2" data-rule="${esc(r.id)}" data-ver="B"><span class="rid">${esc(r.id)}</span><span class="rt"><b>${esc(r.clause)}</b><span>${esc(r.plain)}</span></span>${r.versions.length < nVer ? `<span class="only">${r.versions.includes('B') ? 'new' : 'removed'}</span>` : ''}</button>`;
const more = (act: string, label: string) => `<button class="morelink" data-act="${act}">${label} <span>→</span></button>`;
const go = (tab: string, label: string) => `<button class="morelink" data-tab="${tab}">${label} <span>→</span></button>`;

interface Measure { label: string; x: number; y: number; money: boolean; goodDown: boolean }
function measures(va: string, vb: string): Measure[] {
  const crowd = S.def!.crowd, info = S.info!, a = cv(va, vb), b = cv(vb, va);
  const oa = crowd.map((_p, i) => crowdOutcome(a, i)), ob = crowd.map((_p, i) => crowdOutcome(b, i));
  const out: Measure[] = [];
  for (const [k, label] of Object.entries(info.flagLabels)) {
    const x = oa.filter((o) => o?.flags[k]).length, y = ob.filter((o) => o?.flags[k]).length;
    if (x || y) out.push({ label, x, y, money: false, goodDown: !/no income tax|rebate/i.test(label) });
  }
  for (const [k, label] of Object.entries(info.amountLabels)) {
    const sum = (os: (Outcome | undefined)[]) => os.reduce((s, o) => s + (o?.amounts[k] ?? 0), 0);
    out.push({ label: `${label}, average`, x: sum(oa) / crowd.length, y: sum(ob) / crowd.length, money: true, goodDown: true });
  }
  return out;
}
/** What moved: one dumbbell per measure that changed, from before (hollow) to after (filled). */
function dumbbells(va: string, vb: string, limit = 4): string {
  const ms = measures(va, vb);
  const moved = ms.filter((m) => Math.round(m.x) !== Math.round(m.y)).sort((p, q) => Math.abs(q.y - q.x) / Math.max(1, q.x) - Math.abs(p.y - p.x) / Math.max(1, p.x));
  const fmt = (m: Measure, v: number) => (m.money ? `₹${Math.round(v).toLocaleString('en-IN')}` : Math.round(v).toLocaleString());
  const rowsHtml = moved.slice(0, limit).map((m) => {
    const hi = Math.max(m.x, m.y) || 1, px = (m.x / hi) * 100, py = (m.y / hi) * 100;
    const good = (m.y < m.x) === m.goodDown, cls = good ? 'b' : 'w';
    const chg = m.x ? `${m.y > m.x ? '+' : '−'}${pctTxt(Math.abs(m.y - m.x) / m.x)}` : 'new';
    return `<div class="db"><div class="dbh"><span>${esc(m.label)}</span><span class="v">${fmt(m, m.x)} → <b class="${good ? 'ok' : 'bad'}">${fmt(m, m.y)}</b><em class="${good ? 'ok' : 'bad'}">${chg}</em></span></div>
      <div class="dbt"><i class="seg ${cls}" style="left:${Math.min(px, py)}%;width:${Math.abs(py - px)}%"></i><i class="d0" style="left:${px}%"></i><i class="d1 ${cls}" style="left:${py}%"></i></div></div>`;
  }).join('');
  return moved.length ? rowsHtml : '<p class="hint">No measure changes at this setting.</p>';
}

/** Named residents whose outcome changes, biggest change first. */
function changedPeople(va: string, vb: string): Persona[] {
  const amt = Object.keys(S.info!.amountLabels).slice(-1)[0];
  const mag = (p: Persona) => { const oa = outcomeOf(cv(va, vb), p.id), ob = outcomeOf(cv(vb, va), p.id); const x = amt ? oa?.amounts?.[amt] ?? 0 : 0, y = amt ? ob?.amounts?.[amt] ?? 0 : 0; return Math.abs(y - x) + (oa?.status !== ob?.status ? 1e9 : 0); };
  return S.info!.personas.filter((p) => differs(outcomeOf(cv(va, vb), p.id), outcomeOf(cv(vb, va), p.id))).sort((p, q) => mag(q) - mag(p));
}
function personRow(p: Persona, va: string, vb: string): string {
  const oa = outcomeOf(cv(va, vb), p.id), ob = outcomeOf(cv(vb, va), p.id);
  const amt = Object.keys(S.info!.amountLabels).slice(-1)[0];
  const x = amt ? oa?.amounts?.[amt] : undefined, y = amt ? ob?.amounts?.[amt] : undefined;
  const move = x !== undefined && y !== undefined && x !== y
    ? `<span class="money">₹${Math.round(x).toLocaleString('en-IN')} → <b class="${y < x ? 'ok' : 'bad'}">₹${Math.round(y).toLocaleString('en-IN')}</b></span>`
    : oa && ob && oa.status !== ob.status ? `<span class="badge ${ob.status}">${ob.status}</span>` : '';
  const r = S.swarm.reactions[p.id];
  return `<button class="person" data-pick="${p.id}"><span class="avatar sm ${r ? r.stance : ''}">${esc(initials(p.name))}</span><span class="pt"><b>${esc(p.name)}</b><small>${esc(p.occupation)} · ${esc(p.locality)}</small>${r ? `<i>“${esc(r.bubble)}”</i>` : ''}</span>${move}</button>`;
}
function answerBar(ans: PollResult['answers'][string][]): string {
  const y = ans.filter((a) => a.answer === 'yes').length, no = ans.filter((a) => a.answer === 'no').length;
  return stanceBar(y, ans.length - y - no, no, ['yes', 'unsure', 'no']);
}
const answerRow = (a: PollResult['answers'][string]) => { const pp = S.info!.personas.find((x) => x.id === a.id); return pp ? `<button class="person" data-pick="${pp.id}"><span class="dot ${a.answer}"></span><span class="pt"><b>${esc(pp.name)} <small>· ${esc(pp.occupation)}</small></b><i>“${esc(a.reason)}”</i></span></button>` : ''; };

function whoAnswer(): string {
  if (!S.compiled.A || !S.compiled.B) return S.busy.compile ? 'Waiting for the law to run' : 'Not run yet';
  const d = delta('A', 'B');
  if (!d.changed) return 'No one changes at this setting';
  return d.worse >= d.better ? `${d.worse.toLocaleString()} worse off` : `${d.better.toLocaleString()} better off`;
}

// ── the top bar: the law, the situation, and one box to ask the city anything ──

type Intent = { kind: 'poll' } | { kind: 'person'; id: string } | { kind: 'amend' } | { kind: 'group'; sector: string };
function matchSector(word: string): string | null {
  const stem = word.toLowerCase().replace(/s$/, '');
  if (stem.length < 3) return null;
  const crowd = S.def!.crowd;
  const bySector = [...new Set(crowd.map(sectorOf))].find((s) => s.toLowerCase().includes(stem));
  if (bySector) return bySector;
  const p = S.info!.personas.find((q) => q.occupation.toLowerCase().includes(stem) || q.archetype.toLowerCase().includes(stem));
  return p ? sectorOf(p) : null;
}
function detectIntent(t: string): Intent {
  const low = t.trim().toLowerCase();
  if (/^(what if|suppose|amend|change it|make it|exempt|allow|ban|raise|lower|increase|reduce|remove|add)\b/.test(low)) return { kind: 'amend' };
  const m = low.match(/^(?:ask|@)\s*(?:the\s+|all\s+)?([a-z][a-z-]{1,24})\b/);
  if (m) {
    const p = S.info!.personas.find((q) => first(q.name).toLowerCase() === m[1]);
    if (p) return { kind: 'person', id: p.id };
    const sec = matchSector(m[1]);
    if (sec) return { kind: 'group', sector: sec };
  }
  return { kind: 'poll' };
}
function currentIntent(): Intent {
  const t = S.cmd.trim();
  const auto = detectIntent(t);
  const o = S.intentOver;
  if (!o) return auto;
  if (o === 'person') return { kind: 'person', id: auto.kind === 'person' ? auto.id : S.selected ?? changedPeople('A', 'B')[0]?.id ?? S.info!.personas[0].id };
  if (o === 'group') return { kind: 'group', sector: auto.kind === 'group' ? auto.sector : S.focus?.key === 'sector' ? S.focus.label : topSector() };
  return { kind: o } as Intent;
}
function topSector(): string {
  const g = agg('A', 'B');
  if (!g) return sectorOf(S.info!.personas[0]);
  return groupBy(g, sectorOf).filter((x) => S.info!.personas.filter((p) => sectorOf(p) === x.label).length >= 2).sort((a, b) => shareOf(b) - shareOf(a))[0]?.label ?? sectorOf(S.info!.personas[0]);
}
const intentLabel = (it: Intent) => it.kind === 'poll' ? `Everyone · ${S.info!.personas.length} ${popWord()}` : it.kind === 'person' ? first(S.info!.personas.find((p) => p.id === it.id)?.name ?? 'One person') : it.kind === 'group' ? it.sector : 'What if · amend the law';

function renderTop() {
  const el = $('top');
  if (!S.info || S.home || S.busy.studio) { el.className = ''; el.innerHTML = ''; return; }
  el.className = 'show';
  const info = S.info, ready = !!(S.compiled.A && S.compiled.B);
  const hadFocus = document.activeElement?.id === 'cmd';
  const caret = hadFocus ? (document.getElementById('cmd') as HTMLInputElement).selectionStart : null;
  const it = currentIntent();
  el.innerHTML = `<div class="tcard">
      <button class="back" id="tohome" title="All examples">‹</button>
      <div class="tt"><b>${esc(questionOf(info).q)}</b><span>${info.versions.map((v) => `<button class="vlink" data-doc="${v.id}" title="Read the full text">${esc(v.label)}</button>`).join(' → ')} · ${S.def!.crowd.length.toLocaleString()} ${popWord()}</span></div>
      ${info.controls.length ? `<div class="ctls">${info.controls.map((c) => `<div class="seg2 ctl sm" title="${esc(c.label)}">${c.options.map((o) => `<button data-ctl="${c.key}" data-val="${esc(o.value)}" class="${String(S.ctx[c.key] ?? c.default) === String(o.value) ? 'on' : ''}">${esc(o.label)}</button>`).join('')}</div>`).join('')}</div>` : ''}
    </div>
    <div class="cmdwrap ${S.cmdOpen ? 'open' : ''}">
      <form class="cmd" id="cmdform"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 5h16v11H9l-5 4z"/></svg>
        <input id="cmd" autocomplete="off" placeholder="${ready ? (innerWidth < 1500 ? 'Ask the city anything…' : 'Ask the city: everyone, a sector, one person, or “What if …”') : 'The law is running…'}" value="${esc(S.cmd)}" ${ready ? '' : 'disabled'} />
        <span class="intent">${esc(intentLabel(it))}</span><button class="primary" ${ready && S.cmd.trim() ? '' : 'disabled'}>Ask</button></form>
      ${S.cmdOpen && ready ? cmdMenu(it) : ''}
    </div>
    <div class="tright">
      <button class="pill2 ${S.story >= 0 ? 'on' : ''}" id="storybtn" title="A guided tour of this law" aria-label="${S.story >= 0 ? 'Stop tour' : 'Tour'}"><span class="ico">${S.story >= 0 ? '■' : '▶'}</span><span class="lbl">${S.story >= 0 ? 'Stop tour' : 'Tour'}</span></button>
      <button class="pill2" id="uploadbtn" title="Test your own policy document" aria-label="Your law"><span class="ico">＋</span><span class="lbl">Your law</span></button>
      ${STATIC ? `<button class="pill2 keyb ${S.noLive ? '' : 'on'}" id="keybtn" title="${S.noLive ? 'Saved runs only. Add your own API key to run anything new' : 'Live calls use your key'}" aria-label="API key"><span class="ico">${KEYICON}</span><span class="lbl">${S.noLive ? 'Add key' : `Live · ${esc(localApi?.keyProvider(localApi.storedKey()) ?? '')}`}</span></button>` : ''}
    </div>`;
  wireTop(el);
  if (hadFocus) { const i = document.getElementById('cmd') as HTMLInputElement; i.focus(); if (caret !== null) i.setSelectionRange(caret, caret); }
}

function cmdMenu(it: Intent): string {
  const info = S.info!;
  const kinds: [string, string][] = [['poll', 'Everyone'], ['group', it.kind === 'group' ? it.sector : 'A group'], ['person', it.kind === 'person' ? first(info.personas.find((p) => p.id === it.id)!.name) : 'One person'], ['amend', 'What if']];
  const savedPolls = new Set(S.examples.polls.map((q) => q.toLowerCase()));
  const savedCh = new Map(S.examples.changes.map((c) => [c.text.trim(), c.saved]));
  const p0 = changedPeople('A', 'B')[0] ?? info.personas[0];
  const sec = topSector();
  const items: { kind: string; text: string; saved: boolean; live: string }[] = [
    ...[...new Set([...S.examples.polls, ...(POLL_IDEAS[info.id] ?? ['Will this change how you get to work?', 'Is this rule fair to people like you?'])])].slice(0, 3).map((q) => ({ kind: 'Everyone', text: q, saved: savedPolls.has(q.toLowerCase()), live: '~30 s' })),
    { kind: sec, text: `Ask the ${sec.toLowerCase()}: ${groupIdea()}`, saved: groupSaved(sec, groupIdea()), live: '~20 s' },
    ...S.examples.groups.filter((g) => !(g.sector === sec && g.question.toLowerCase() === groupIdea().toLowerCase())).slice(0, 1).map((g) => ({ kind: g.sector, text: `Ask the ${g.sector.toLowerCase()}: ${g.question}`, saved: true, live: '' })),
    { kind: first(p0.name), text: `Ask ${first(p0.name)}: what will you do differently now?`, saved: S.examples.asks.some((a) => a.personaId === p0.id && /differently/i.test(a.question)), live: '~10 s' },
    ...(SUGGEST[info.id] ?? []).slice(0, 2).map((t) => ({ kind: 'What if', text: `What if: ${t}`, saved: !!savedCh.get(t.trim()), live: '~40 s' })),
  ];
  return `<div class="cmdmenu"><div class="kinds">${kinds.map(([k, l]) => `<button data-intent="${k}" class="${it.kind === k ? 'on' : ''}">${esc(l)}</button>`).join('')}<span class="mute">or let it guess from what you type</span></div>
    ${items.map((x) => `<button class="cmditem" data-cmd="${esc(x.text)}"><span class="k">${esc(x.kind)}</span><span class="t">${esc(x.text)}</span>${speed(x.saved, x.live)}</button>`).join('')}</div>`;
}

function wireTop(el: HTMLElement) {
  const input = el.querySelector<HTMLInputElement>('#cmd');
  $('tohome').onclick = () => { S.home = true; S.tab = null; S.story = -1; render(); };
  el.querySelectorAll<HTMLButtonElement>('[data-ctl]').forEach((b) => (b.onclick = () => { const raw = b.dataset.val!; S.ctx[b.dataset.ctl!] = isNaN(Number(raw)) ? raw : Number(raw); S.poll = null; S.focus = null; void refreshExamples(); paintScene(); render(); }));
  el.querySelectorAll<HTMLButtonElement>('[data-doc]').forEach((b) => (b.onclick = () => { S.docVer = b.dataset.doc!; S.tab = 'doc'; render(); }));
  $('storybtn').onclick = () => (S.story >= 0 ? stopStory() : void storyGo(0));
  $('uploadbtn').onclick = () => openDoc(S.compiled.B ? 'version' : 'new');
  const kb = document.getElementById('keybtn'); if (kb) kb.onclick = () => openKey();
  if (!input) return;
  input.onfocus = () => { if (!S.cmdOpen) { S.cmdOpen = true; renderTop(); } };
  input.oninput = () => { S.cmd = input.value; const it = currentIntent(); const tag = el.querySelector('.intent'); if (tag) tag.textContent = intentLabel(it); el.querySelectorAll<HTMLButtonElement>('[data-intent]').forEach((b) => b.classList.toggle('on', b.dataset.intent === it.kind)); (el.querySelector('#cmdform button.primary') as HTMLButtonElement).disabled = !S.cmd.trim(); };
  input.onkeydown = (e) => { if (e.key === 'Escape') { S.cmdOpen = false; input.blur(); renderTop(); } };
  el.querySelectorAll<HTMLButtonElement>('[data-intent]').forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); S.intentOver = b.dataset.intent as Intent['kind']; renderTop(); }));
  el.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); S.cmd = b.dataset.cmd!; S.intentOver = null; void submitCmd(); }));
  ($('cmdform') as HTMLFormElement).onsubmit = (e) => { e.preventDefault(); void submitCmd(); };
}
document.addEventListener('mousedown', (e) => { if (S.cmdOpen && !(e.target as HTMLElement).closest?.('.cmdwrap')) { S.cmdOpen = false; renderTop(); } });

async function submitCmd() {
  const text = S.cmd.trim();
  if (!text || !S.compiled.B) return;
  const it = currentIntent();
  S.cmdOpen = false; S.cmd = ''; S.intentOver = null;
  (document.activeElement as HTMLElement | null)?.blur?.();
  renderTop();
  if (it.kind === 'poll') { S.tab = 'answers'; await runPoll(text); }
  else if (it.kind === 'person') { pick(it.id); await askResident(text.replace(/^(ask|@)\s*\w+[,:]?\s*/i, '') || text); }
  else if (it.kind === 'group') await runGroup(it.sector, text.replace(/^(ask|@)\s+(the\s+|all\s+)?[^:?]{1,40}:\s*/i, '') || text);
  else { S.amendment = text.replace(/^(what if|suppose)\s*:?\s*/i, ''); S.tab = 'change'; render(); await runPatch(); }
}

// ── the strip: insight cards and faces ──

interface ICard { id: string; title: string; value: string; viz: string; foot?: string; tab: string; state?: 'run' | 'wait' | 'cta' }
function insightCards(): ICard[] {
  const info = S.info!, ready = !!(S.compiled.A && S.compiled.B);
  const lead = S.leadSet.B ?? S.compiled.B;
  const rules = new Set(Object.values(S.leadSet).flatMap((c) => c.rules.map((r) => r.id)));
  const out: ICard[] = [];
  out.push({ id: 'law', title: 'The law', tab: 'law', value: S.busy.compile ? 'Compiling…' : lead ? `${rules.size} rules` : 'Not compiled', state: S.busy.compile ? 'run' : undefined, viz: lead ? `<div class="mini-t">${(() => { const nV = Object.keys(S.leadSet).length || 2; const ch = lead.rules.filter((r) => r.versions.length < nV).length; return `<b>${ch}</b> changed by the new version`; })()}</div>${trustChips(Object.values(S.leadSet), false)}` : `<div class="mini-t">${esc(short(S.models.lead))} writes both versions as one program</div>` });
  const g = ready ? agg('A', 'B') : null;
  if (!g) {
    for (const [id, t] of [['impact', 'Who it affects'], ['sectors', 'Sectors'], ['income', 'Who pays'], ['places', unitName() === 'state' ? 'States' : 'Districts']] as const) out.push({ id, title: t, tab: id, value: '—', viz: '<div class="skel"></div>', state: 'wait' });
    return out;
  }
  const d = delta('A', 'B');
  out.unshift({ id: 'impact', title: 'Who it affects', tab: 'impact', value: d.changed ? (d.worse >= d.better ? `<b class="bad">${d.worse.toLocaleString()}</b> worse off` : `<b class="ok">${d.better.toLocaleString()}</b> better off`) : 'No one changes', viz: miniPop(d.worse, d.better, g.n), foot: d.money ? `<b class="${d.money < 0 ? 'bad' : 'ok'}">${inrK(d.money)}</b> ${esc(info.moneyUnit)} in total` : `of ${g.n.toLocaleString()} ${popWord()}` });
  {
    const pair = mePair(), h = S.me?.res && pair ? meHeadline(S.me.p, S.me.res[pair.va], S.me.res[pair.vb]) : null;
    out.splice(1, 0, { id: 'me', title: 'You', tab: 'me', state: h ? undefined : 'cta', value: h ? `<b class="${h.tone === 'bad' ? 'bad' : h.tone === 'ok' ? 'ok' : ''}">${esc(h.big)}</b>` : 'What does it do to you?', viz: `<div class="mini-t">${h ? esc(`${S.me!.p.occupation}, ${S.me!.p.age}`) : 'Describe yourself; the same compiled law runs on you, in your browser.'}</div>`, foot: h ? 'change your profile →' : 'instant · nothing leaves the page' });
  }
  const secs = groupBy(g, sectorOf).sort((a, b) => shareOf(b) - shareOf(a));
  out.push({ id: 'sectors', title: 'Sectors', tab: 'sectors', value: secs[0] && shareOf(secs[0]) ? esc(secs[0].label) : 'Spread evenly', viz: treemap(g, false), foot: secs[0] && shareOf(secs[0]) ? `${pctTxt(shareOf(secs[0]))} of them affected` : '' });
  const bl = burdenLine(g);
  out.push({ id: 'income', title: 'Who pays', tab: 'income', value: esc(bl.short), viz: incomeChart(g, false), foot: 'poorest → richest fifth' });
  const units = groupBy(g, CUT.unit.key).sort((a, b) => shareOf(b) - shareOf(a));
  out.push({ id: 'places', title: unitName() === 'state' ? 'States' : 'Districts', tab: 'places', value: units[0] && shareOf(units[0]) ? esc(units[0].label) : 'Even everywhere', viz: `<div class="minirank">${units.slice(0, 3).map((x) => `<div><span>${esc(x.label)}</span><i><b class="${x.worse >= x.better ? 'w' : 'b'}" style="width:${(shareOf(x) / Math.max(shareOf(units[0]), 0.0001)) * 100}%"></b></i></div>`).join('')}</div>`, foot: units[0] ? `${pctTxt(shareOf(units[0]))} affected there` : '' });
  const rs = Object.values(S.swarm.reactions);
  const cnt = (st: string) => rs.filter((r) => r.stance === st).length;
  if (S.swarm.result || S.busy.swarm) {
    out.push({ id: 'voices', title: 'What people say', tab: 'voices', state: S.busy.swarm ? 'run' : undefined, value: S.busy.swarm ? `Interviewing… ${rs.length}` : `<b class="bad">${cnt('oppose')}</b> oppose · <b class="ok">${cnt('support')}</b> support`, viz: `<div class="popbar mini st"><i class="b" style="width:${(cnt('support') / Math.max(1, rs.length)) * 100}%"></i><i class="a" style="width:${(cnt('mixed') / Math.max(1, rs.length)) * 100}%"></i><i class="w" style="width:${(cnt('oppose') / Math.max(1, rs.length)) * 100}%"></i></div><div class="faces">${rs.slice(0, 7).map((r) => { const p = info.personas.find((x) => x.id === r.id); return p ? `<span class="avatar xs ${r.stance}">${esc(initials(p.name))}</span>` : ''; }).join('')}</div>`, foot: `${rs.length} interviewed by AI agents` });
    if (S.swarm.result) {
      out.push({ id: 'behaviour', title: 'What they will do', tab: 'behaviour', value: `<b class="${rs.some((r) => !r.willComply) ? 'bad' : 'ok'}">${rs.filter((r) => !r.willComply).length}</b> won’t comply`, viz: behaviourBar(rs, false), foot: S.opinion ? `model: ${pct(S.opinion.test.stanceCorrect, S.opinion.test.n)} right on unseen interviews` : '' });
      const lp = S.swarm.result.synthesis.loopholes;
      out.push({ id: 'loopholes', title: 'Loopholes', tab: 'loopholes', value: `<b>${lp.length}</b> found`, viz: `<div class="mini-t">${lp.slice(0, 2).map((l) => `<div class="ml"><span class="sev ${l.severity}">${l.severity}</span>${esc(l.title)}</div>`).join('')}</div>` });
      out.push({ id: 'townhall', title: 'Townhall', tab: 'townhall', value: esc(S.swarm.result.synthesis.townhall.group), viz: `<div class="mini-t q">“${esc(S.swarm.result.synthesis.townhall.lines[0]?.text.slice(0, 90) ?? '')}…”</div>` });
    }
  } else {
    out.push({ id: 'voices', title: 'What people say', tab: 'voices', state: 'cta', value: `Interview ${info.personas.length}`, viz: `<div class="mini-t">One AI agent per ${unitName()} plays its ${popWord()}, told only what the law does to them.</div>`, foot: 'saved run replays instantly' });
  }
  if (S.group) out.push({ id: 'group', title: `${S.group.sector} talk`, tab: 'group', state: S.group.running ? 'run' : undefined, value: esc(S.group.question.length > 34 ? S.group.question.slice(0, 32) + '…' : S.group.question), viz: `<div class="faces">${S.group.ids.map((id) => { const p = info.personas.find((x) => x.id === id); return p ? `<span class="avatar xs">${esc(initials(p.name))}</span>` : ''; }).join('')}</div>`, foot: `${S.group.lines.length} messages` });
  if (S.poll) { const ans = Object.values(S.poll.answers), y = ans.filter((a) => a.answer === 'yes').length, no = ans.filter((a) => a.answer === 'no').length; out.push({ id: 'answers', title: 'Your question', tab: 'answers', state: S.poll.running ? 'run' : undefined, value: `<b class="ok">${pct(y, ans.length)}</b> say yes`, viz: `<div class="mini-t q">“${esc(S.poll.question)}”</div><div class="popbar mini st"><i class="b" style="width:${(y / Math.max(1, ans.length)) * 100}%"></i><i class="a" style="width:${((ans.length - y - no) / Math.max(1, ans.length)) * 100}%"></i><i class="w" style="width:${(no / Math.max(1, ans.length)) * 100}%"></i></div>` }); }
  const fl: Record<string, number> = {};
  g.sa.forEach((s, i) => { if (s !== g.sb[i] && s && g.sb[i]) fl[`${s} → ${g.sb[i]}`] = (fl[`${s} → ${g.sb[i]}`] ?? 0) + 1; });
  const topFlow = Object.entries(fl).sort((a, b) => b[1] - a[1])[0];
  out.push({ id: 'flow', title: 'Status shifts', tab: 'flow', value: topFlow ? `<b>${topFlow[1].toLocaleString()}</b> now ${esc(topFlow[0].split(' → ')[1])}` : 'No status changes', viz: sankey(g, false) });
  const xs: number[] = []; g.dm.forEach((v) => { if (v) xs.push(v); }); xs.sort((a, b) => a - b);
  out.push({ id: 'spread', title: 'Money per person', tab: 'spread', value: xs.length ? `<b class="${xs[Math.floor(xs.length / 2)] < 0 ? 'bad' : 'ok'}">${inr(xs[Math.floor(xs.length / 2)])}</b> median` : 'No money change', viz: histogram(g, false), foot: xs.length ? `${esc(info.moneyUnit)}, for the ${xs.length.toLocaleString()} it changes` : '' });
  const cv = S.compiled.C ? delta('B', 'C') : null;
  out.push({ id: 'change', title: 'Try a change', tab: 'change', state: S.busy.patch ? 'run' : cv ? undefined : 'cta', value: S.busy.patch ? 'Compiling…' : cv ? (cv.better >= cv.worse ? `<b class="ok">${cv.better.toLocaleString()}</b> better off` : `<b class="bad">${cv.worse.toLocaleString()}</b> worse off`) : 'What if …', viz: cv ? miniPop(cv.worse, cv.better, S.def!.crowd.length) : `<div class="mini-t">Amend it in plain words, or upload another version.</div>`, foot: cv ? 'your version vs the new one' : '' });
  out.push({ id: 'trust', title: 'Can you trust it?', tab: 'trust', state: S.busy.gap || S.busy.cross ? 'run' : undefined, value: S.def!.golden.length ? `<b class="ok">${trustAnswer()}</b> legal tests` : 'No tests yet', viz: S.def!.golden.length ? `<div class="minirank">${[S.models.lead, ...S.models.baselines].map((m) => { const by = m === S.models.lead ? S.leadSet : S.baseline[m] ?? {}; const cs = Object.values(by); const gp = cs.reduce((s, c) => s + (c.golden?.passed ?? 0), 0), gt = cs.reduce((s, c) => s + (c.golden?.total ?? 0), 0); return gt ? `<div><span>${esc(short(m))}</span><i><b class="${gp === gt ? 'b' : 'w'}" style="width:${(gp / gt) * 100}%"></b></i></div>` : ''; }).join('')}</div>` : `<div class="mini-t">Run a second, independent compile to compare.</div>` });
  return out;
}

function renderStrip() {
  const el = $('strip');
  if (S.home || (!S.info && !S.busy.studio)) { el.className = ''; el.innerHTML = ''; return; }
  if (S.busy.studio) { el.className = 'show studio'; el.innerHTML = studioProgress(); return; }
  el.className = `show ${S.stripMode === 'min' ? 'min' : ''}`;
  const keepScroll = el.querySelector('.cards')?.scrollLeft ?? 0;
  const cards = insightCards().filter((c) => !S.hiddenCards.has(c.id));
  const nHidden = insightCards().filter((c) => S.hiddenCards.has(c.id)).length;
  const head = `<div class="shd"><div class="seg2 sm"><button data-strip="insights" class="${S.stripMode === 'insights' ? 'on' : ''}">Insights</button><button data-strip="people" class="${S.stripMode === 'people' ? 'on' : ''}">People · ${S.info!.personas.length}</button></div>
    ${nHidden ? `<button class="morelink" id="unhide">${nHidden} hidden · show</button>` : ''}<span style="flex:1"></span>
    <button class="iconbtn sm" id="stripmin" title="${S.stripMode === 'min' ? 'Show' : 'Hide'} the cards">${S.stripMode === 'min' ? '▴' : '▾'}</button></div>`;
  if (S.stripMode === 'min') { el.innerHTML = head; wireStrip(el); return; }
  const body = S.stripMode === 'people' ? facesStrip() : cards.map((c) => `<div class="ic ${S.tab === c.tab ? 'on' : ''} ${c.state ?? ''}" data-tab="${c.tab}" role="button" tabindex="0">
      <div class="ich"><span>${c.title}</span>${c.state === 'run' ? '<span class="spin dark"></span>' : ''}<button class="x" data-hide="${c.id}" title="Hide this card">×</button></div>
      <div class="icv">${c.value}</div><div class="icz">${c.viz}</div>${c.foot ? `<div class="icf">${c.foot}</div>` : ''}</div>`).join('');
  el.innerHTML = `${head}<div class="cards ${S.stripMode}">${body}</div>`;
  const cardsEl = el.querySelector('.cards') as HTMLElement;
  cardsEl.scrollLeft = keepScroll;
  cardsEl.onwheel = (e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { cardsEl.scrollLeft += e.deltaY; e.preventDefault(); } };
  wireStrip(el);
}

function facesStrip(): string {
  const info = S.info!;
  const ch = S.compiled.B ? changedPeople('A', 'B') : [];
  const rest = info.personas.filter((p) => !ch.includes(p));
  const list = [...ch, ...rest.filter((p) => S.swarm.reactions[p.id]), ...rest.filter((p) => !S.swarm.reactions[p.id])].slice(0, 60);
  return list.map((p) => {
    const r = S.swarm.reactions[p.id];
    const oa = outcomeOf(cv('A', 'B'), p.id), ob = outcomeOf(cv('B', 'A'), p.id);
    const im = ob && oa ? S.def!.impact(p, ob).moneyINR - S.def!.impact(p, oa).moneyINR : 0;
    return `<button class="face ${S.selected === p.id ? 'on' : ''}" data-pick="${p.id}"><span class="avatar ${r?.stance ?? ''}">${esc(initials(p.name))}</span><b>${esc(p.name)}</b><small>${esc(p.occupation)}</small>
      <span class="fo">${ob ? (differs(oa, ob) ? (im ? `<b class="${im < 0 ? 'bad' : 'ok'}">${inr(im)}</b>` : `<span class="badge ${ob.status}">${ob.status}</span>`) : '<span class="mute">unchanged</span>') : ''}</span>
      ${r ? `<i>“${esc(r.bubble)}”</i>` : ''}</button>`;
  }).join('');
}

function wireStrip(el: HTMLElement) {
  el.querySelectorAll<HTMLButtonElement>('[data-strip]').forEach((b) => (b.onclick = () => { S.stripMode = b.dataset.strip as typeof S.stripMode; renderStrip(); }));
  const mn = document.getElementById('stripmin');
  if (mn) mn.onclick = () => { S.stripMode = S.stripMode === 'min' ? 'insights' : 'min'; render(); };
  const uh = document.getElementById('unhide');
  if (uh) uh.onclick = () => { S.hiddenCards.clear(); renderStrip(); };
  el.querySelectorAll<HTMLButtonElement>('[data-hide]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); S.hiddenCards.add(b.dataset.hide!); if (S.tab === b.dataset.hide) S.tab = null; render(); }));
  el.querySelectorAll<HTMLElement>('.ic[data-tab]').forEach((b) => {
    b.onclick = (e) => { if ((e.target as HTMLElement).closest('[data-focus]')) return; openTab(b.dataset.tab as Tab); };
    b.onkeydown = (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === b) { e.preventDefault(); openTab(b.dataset.tab as Tab); } };
  });
  el.querySelectorAll<HTMLElement>('[data-pick]').forEach((b) => (b.onclick = () => pick(b.dataset.pick!)));
  el.querySelectorAll<HTMLElement>('.ic [data-focus]').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    const tab = (b.closest('.ic') as HTMLElement).dataset.tab as Tab;
    if (S.tab !== tab) S.tab = tab;
    setFocus(b.dataset.fkey as CutKey, b.dataset.focus!);
  }));
}

/** Once per device, after the first law has run: where to go next. */
function firstHint() {
  if (navigator.webdriver && !location.search.includes('hint')) return; // keep recordings clean
  try { if (localStorage.getItem('enact.hinted')) return; localStorage.setItem('enact.hinted', '1'); } catch { return; }
  setTimeout(() => {
    const box = document.querySelector('#top.show .cmdwrap')?.getBoundingClientRect();
    if (!box || S.home || S.story >= 0 || document.getElementById('modal')) return;
    const h = document.createElement('div');
    h.id = 'firsthint';
    h.innerHTML = `<b>Explore freely.</b> Open any card below (<b>You</b> runs the law on your own profile), tap a person on the map, or ask the city a question here. <button aria-label="Close">Got it</button>`;
    h.style.top = `${Math.round(box.bottom + 10)}px`;
    h.style.left = `${Math.round(Math.max(8, Math.min(box.left + 24, innerWidth - 328)))}px`;
    document.body.appendChild(h);
    const bye = () => { h.classList.add('out'); setTimeout(() => h.remove(), 300); window.removeEventListener('pointerdown', bye, true); };
    setTimeout(() => window.addEventListener('pointerdown', bye, true), 50);
    setTimeout(bye, 12000);
  }, 700);
}

function openTab(t: Tab, toggle = true) {
  if (toggle && S.tab === t) { S.tab = null; render(); return; }
  S.tab = t;
  if (t === 'voices' && !S.swarm.result && !S.busy.swarm && S.compiled.B) void runSwarm(false);
  if (t === 'townhall' || t === 'behaviour' || t === 'loopholes') { /* need interviews: the views say so */ }
  render();
}

// ── the side panel: one chart, one list, one person at a time ──

const viewNeedsRun = () => `<p class="hint">The law is still running.</p>`;
function viewImpact(): string {
  const g = agg('A', 'B'); if (!g) return viewNeedsRun();
  const d = delta('A', 'B'), info = S.info!;
  const people = changedPeople('A', 'B');
  return `<p class="lede2">${d.changed ? `Under ${esc(verLabel('B'))}, <b class="${d.worse >= d.better ? 'bad' : 'ok'}">${(d.worse >= d.better ? d.worse : d.better).toLocaleString()}</b> of ${g.n.toLocaleString()} ${popWord()} are ${d.worse >= d.better ? 'worse' : 'better'} off than under ${esc(verLabel('A'))}.` : `At this setting nobody’s outcome changes. Try another ${esc(info.controls[0]?.label.toLowerCase() ?? 'setting')}.`}</p>
    ${popBar(d.worse, d.better, g.n)}
    ${d.money ? `<p class="bigline"><b class="${d.money < 0 ? 'bad' : 'ok'}">${inrK(d.money)}</b> ${d.money < 0 ? 'lost' : 'gained'} in total, ${esc(info.moneyUnit)}</p>` : ''}
    <h3 class="sub">What moves</h3>${dumbbells('A', 'B', 5)}
    <div class="links">${go('sectors', 'By sector')}${go('income', 'By income')}${go('places', `By ${unitName()}`)}${go('flow', 'Status shifts')}</div>
    <h3 class="sub">People it changes <span class="mute">${people.length} of ${info.personas.length} named</span></h3>
    ${people.slice(0, 8).map((p) => personRow(p, 'A', 'B')).join('')}
    <p class="prov">From executing both versions on every synthetic resident. Rupee figures use a fixed, stated cost model.</p>`;
}
function viewSectors(): string {
  const g = agg('A', 'B'); if (!g) return viewNeedsRun();
  const secs = sectorGroups(g);
  const ranked = [...secs].sort((a, b) => shareOf(b) - shareOf(a));
  const f = S.focus?.key === 'sector' ? secs.find((x) => x.label === S.focus!.label) : null;
  const named = f ? S.info!.personas.filter((p) => sectorOf(p) === f.label) : [];
  return `<p class="lede2">${ranked[0] && shareOf(ranked[0]) ? `<b>${esc(ranked[0].label)}</b> carries the most: ${pctTxt(shareOf(ranked[0]))} of its ${ranked[0].n.toLocaleString()} people change outcome.` : 'No sector stands out.'}</p>
    ${treemap(g, true)}
    <p class="prov">Area: people in the sector. Colour: share whose outcome changes (red worse, green better). Click a sector to see only it on the map.</p>
    ${f ? `<div class="focusbox"><b>${esc(f.label)}</b> · ${f.n.toLocaleString()} people · ${pctTxt(shareOf(f))} affected${f.money ? ` · <b class="${f.money < 0 ? 'bad' : 'ok'}">${inrK(f.money)}</b> ${esc(S.info!.moneyUnit)}` : ''}
      ${named.length >= 2 ? `<div class="btns"><button class="primary" data-group="${esc(f.label)}">Ask the ${esc(f.label.toLowerCase())} together</button>${speed(S.examples.groups.some((x) => x.sector === f.label), '~20 s')}</div>` : ''}
      ${named.slice(0, 4).map((p) => personRow(p, 'A', 'B')).join('')}</div>` : ''}
    <h3 class="sub">Ranked by share affected</h3>${rankBars(ranked, 'sector', 12, true)}`;
}
function viewIncome(): string {
  const g = agg('A', 'B'); if (!g) return viewNeedsRun();
  const bl = burdenLine(g);
  return `<p class="lede2">${esc(bl.text)}</p>${incomeChart(g, true)}
    <p class="prov">The population split into five equal groups by monthly income. Bars: average change per person ${esc(S.info!.moneyUnit)}, everyone in the group counted. Click one to see it on the map.</p>`;
}
function viewPlaces(): string {
  const g = agg('A', 'B'); if (!g) return viewNeedsRun();
  const units = groupBy(g, CUT.unit.key).sort((a, b) => shareOf(b) - shareOf(a));
  return `<p class="lede2">${units[0] && shareOf(units[0]) ? `<b>${esc(units[0].label)}</b> is hit hardest: ${pctTxt(shareOf(units[0]))} of its ${popWord()} change outcome.` : 'No place stands out.'}</p>
    ${rankBars(units, 'unit', 40, true)}<p class="prov">Click a ${unitName()} to outline it on the map. Block height on the map shows the same thing.</p>`;
}
function viewFlow(): string {
  const g = agg('A', 'B'); if (!g) return viewNeedsRun();
  return `<p class="lede2">How ${g.n.toLocaleString()} ${popWord()} move between outcomes, from ${esc(verLabel('A'))} (left) to ${esc(verLabel('B'))} (right).</p>${sankey(g, true)}<p class="prov">Grey bands: same outcome in both. Coloured bands: people whose status changes.</p>`;
}
function viewSpread(): string {
  const g = agg('A', 'B'); if (!g) return viewNeedsRun();
  return `<p class="lede2">The rupee change per person, ${esc(S.info!.moneyUnit)}, for everyone whose money changes. An average hides who loses a lot.</p>${histogram(g, true)}`;
}
function viewVoices(): string {
  const sw = S.swarm, res = sw.result, rs = Object.values(sw.reactions), info = S.info!;
  const cnt = (st: string) => rs.filter((r) => r.stance === st).length;
  const groups = Object.keys(sw.workers);
  if (!groups.length && !res) return `<p class="lede2">One AI agent per ${unitName()} plays its ${popWord()}, told only what the compiled law does to them. Then ${esc(short(S.models.lead))} reads every answer and finds the loopholes.</p><div class="btns"><button class="primary" data-act="swarm">Interview ${info.personas.length} ${popWord()}</button><span class="prov">saved run replays instantly</span></div>`;
  const grid = `<div class="workers">${groups.map((g) => { const w = sw.workers[g]; return `<div class="node ${w.state === 'run' ? 'run' : w.state === 'done' ? 'done' : w.state === 'err' ? 'err' : ''}">${esc(g)}<small>${w.n}</small></div>`; }).join('')}</div>`;
  if (!res) {
    // While the interviews run: every resident is a dot that takes its colour when their answer arrives, and the
    // newest answers are read out below.
    const latest = swarmOrder.slice(-3).reverse().map((id) => sw.reactions[id]).filter(Boolean);
    const lead = sw.lead === 'run' ? `<p class="hint">${esc(short(sw.leadModel || S.models.lead))} is reading all ${rs.length} answers for loopholes…</p>` : '';
    return `<p class="lede2">${groups.length} ${esc(short(sw.workerModel || S.models.worker))} agents are interviewing, one per ${unitName()}${swarmSaved ? ' (saved run)' : ''}.</p>${grid}
      ${stanceBar(cnt('support'), cnt('mixed'), cnt('oppose'))}
      <div class="dotgrid">${info.personas.map((p) => { const r = sw.reactions[p.id]; return r ? `<button class="fdot ${r.stance}" data-pick="${p.id}" title="${esc(p.name)}: “${esc(r.bubble)}”"></button>` : '<span class="fdot wait"></span>'; }).join('')}</div>
      <p class="prov">${rs.length} of ${info.personas.length} answered</p>${lead}
      ${latest.map((r) => { const p = info.personas.find((x) => x.id === r.id); return p ? `<button class="quotecard ${r.stance}" data-pick="${p.id}"><i>“${esc(r.quote)}”</i><small>${esc(p.name)} · ${esc(p.occupation)}</small></button>` : ''; }).join('')}`;
  }
  const pickQ = (st: string) => rs.filter((r) => r.stance === st).sort((a, b) => b.quote.length - a.quote.length)[0];
  return `<p class="headline">${esc(res.synthesis.headline)}</p>
    ${stanceBar(cnt('support'), cnt('mixed'), cnt('oppose'))}
    <div class="dotgrid">${['oppose', 'mixed', 'support'].flatMap((st) => rs.filter((r) => r.stance === st)).map((r) => { const p = info.personas.find((x) => x.id === r.id); return p ? `<button class="fdot ${r.stance}" data-pick="${p.id}" title="${esc(p.name)}, ${esc(p.occupation)}: “${esc(r.bubble)}”"></button>` : ''; }).join('')}</div><p class="prov">One dot per interviewed ${popWord().slice(0, -1)}. Click any to read them.</p>
    ${['oppose', 'mixed', 'support'].map((st) => { const r = pickQ(st); const p = r && info.personas.find((x) => x.id === r.id); return r && p ? `<button class="quotecard ${st}" data-pick="${p.id}"><i>“${esc(r.quote)}”</i><small>${esc(p.name)} · ${esc(p.occupation)}</small></button>` : ''; }).join('')}
    <div class="links">${go('behaviour', 'What they will do')}${go('loopholes', `${res.synthesis.loopholes.length} loopholes`)}${go('townhall', 'Townhall')}${more('swarmlive', 'Interview again, live')}</div>
    ${opinionBlock()}`;
}
function opinionBlock(): string {
  const m = S.opinion;
  if (!m) return S.busy.opinion ? `<p class="hint">${esc(short(S.models.lead))} is turning the interviews into a behaviour model for all ${S.def!.crowd.length.toLocaleString()}…</p>` : '';
  const c = m.crowd.counts;
  const beats = m.test.stanceCorrect > m.baseline.correct;
  return `<h3 class="sub">Everyone, predicted from the interviews</h3>${stanceBar(c.support, c.mixed, c.oppose)}
    <div class="acc"><div><span>Behaviour model</span><i><b class="${beats ? 'b' : 'a'}" style="width:${(m.test.stanceCorrect / m.test.n) * 100}%"></b></i><em>${pct(m.test.stanceCorrect, m.test.n)}</em></div><div><span>Always guessing “${esc(m.baseline.stance)}”</span><i><b style="width:${(m.baseline.correct / m.test.n) * 100}%"></b></i><em>${pct(m.baseline.correct, m.test.n)}</em></div></div>
    <p class="prov">${esc(short(m.model))} wrote <code>predict()</code> from ${m.train.n} interviews; scored on ${m.test.n} it never saw.${beats ? '' : ' No better than guessing here: read it as a rough projection.'}</p>
    <div class="links"><button data-act="opmap" class="morelink ${S.view === 'opinion' ? 'on' : ''}">${S.view === 'opinion' ? 'Showing it on the map' : 'Show it on the map'} <span>→</span></button>${more('replayop', 'Replay predict()')}</div>`;
}
const needSwarm = () => `<p class="hint">This comes from the interviews.</p><div class="btns"><button class="primary" data-act="swarm">Interview ${S.info!.personas.length} ${popWord()}</button></div>`;
function viewBehaviour(): string {
  if (!S.swarm.result) return needSwarm();
  const rs = Object.values(S.swarm.reactions), info = S.info!;
  const bySec = new Map<string, typeof rs>();
  for (const r of rs) { const p = info.personas.find((x) => x.id === r.id); if (p) bySec.set(sectorOf(p), [...(bySec.get(sectorOf(p)) ?? []), r]); }
  const secs = [...bySec].sort((a, b) => b[1].length - a[1].length);
  return `<p class="lede2">What the ${rs.length} interviewed ${popWord()} say they will actually do. <b class="bad">${rs.filter((r) => !r.willComply).length}</b> say they will not comply.</p>
    ${behaviourBar(rs)}
    <h3 class="sub">By sector</h3>
    ${secs.map(([s, list]) => `<div class="bsec"><span>${esc(s)} <small>${list.length}</small></span>${behaviourBar(list, false)}</div>`).join('')}
    ${S.opinion ? `<p class="prov">The behaviour model projects <b>${S.opinion.crowd.counts.wontComply.toLocaleString()}</b> of all ${S.def!.crowd.length.toLocaleString()} would not comply.</p>` : ''}`;
}
function viewLoopholes(): string {
  const res = S.swarm.result; if (!res) return needSwarm();
  return `<p class="lede2">Gaps in the text that residents say they will use. Click one to light up who.</p>${res.synthesis.loopholes.map((l, i) => `<div class="loop" data-loop="${i}"><div class="t"><span>${esc(l.title)}</span><span class="sev ${l.severity}">${l.severity}</span></div><div class="eff">${esc(l.mechanism)}</div><div class="eff mute">${l.personaIds.length} ${popWord()} · gap in ${esc(l.clauseGap)}</div></div>`).join('')}
    ${res.synthesis.amendmentText ? `<div class="btns"><button data-act="tryfix">Try the amendment they suggest</button></div>` : ''}`;
}
function viewTownhall(): string {
  const res = S.swarm.result; if (!res) return needSwarm();
  const th = res.synthesis.townhall;
  return `<p class="lede2">A townhall in ${esc(th.group)}, written from the interviews. Press play to hear it on the map.</p>
    <div class="btns"><button class="primary" data-act="talk">${S.speaking >= 0 ? '■ Stop' : '▶ Play with voices'}</button></div>
    <div class="thread">${th.lines.map((l, i) => { const p = S.info!.personas.find((x) => x.id === l.personaId); const r = S.swarm.reactions[l.personaId]; return `<div class="msg ${S.speaking === i ? 'say' : ''} ${i % 2 ? 'r' : ''}"><button class="avatar xs ${r?.stance ?? ''}" data-pick="${l.personaId}">${esc(initials(p?.name ?? '?'))}</button><div><b>${esc(p ? first(p.name) : '')}</b><span>${esc(l.text)}</span></div></div>`; }).join('')}</div>`;
}
function viewGroup(): string {
  const g = S.group, info = S.info!;
  const ag = agg('A', 'B');
  const secs = ag ? talkableSectors().slice(0, 6).map((label) => ({ label })) : [];
  const cur = g?.sector ?? S.groupSector ?? secs[0]?.label ?? '';
  const pickSec = `<div class="chips">${secs.map((x) => `<button class="chip ${cur === x.label ? 'on' : ''}" data-groupsel="${esc(x.label)}">${esc(x.label)}</button>`).join('')}</div>`;
  const idea = cur && !(g && g.question.toLowerCase() === groupIdea().toLowerCase() && g.sector === cur) ? `<div class="ideas"><button class="idea" data-groupask="${esc(cur)}" ${g?.running ? 'disabled' : ''}><span>${esc(groupIdea())}</span>${speed(groupSaved(cur, groupIdea()), '~20 s')}</button></div>` : '';
  const thread = g ? `<div class="thread">${g.lines.map((l, i) => { const p = info.personas.find((x) => x.id === l.id); const r = S.swarm.reactions[l.id]; return `<div class="msg ${i % 2 ? 'r' : ''}"><button class="avatar xs ${r?.stance ?? ''}" data-pick="${l.id}">${esc(initials(p?.name ?? '?'))}</button><div><b>${esc(p ? `${first(p.name)} · ${p.occupation}` : '')}</b><span>${esc(l.text)}</span></div></div>`; }).join('')}${g.running ? '<div class="msg"><span class="spin dark"></span></div>' : ''}</div>${g.err ? `<p class="errline">${esc(g.err)}</p>` : ''}` : '';
  return `${g ? `<div class="pq">“${esc(g.question)}”</div><p class="prov">${g.ids.length} ${esc(g.sector.toLowerCase())} talk it over${g.model && g.lines.length ? ` · ${esc(short(g.model))}${g.cached ? ' · saved' : ''}` : ''}</p>` : `<p class="lede2">Put a question to a whole group at once. A few of its residents answer and argue with each other.</p>`}
    ${thread}
    <h3 class="sub">Ask a group</h3>${pickSec}${idea}
    <form class="askbox" data-form="group"><input id="groupq" placeholder="Ask the ${esc((cur || 'group').toLowerCase())} something" ${g?.running ? 'disabled' : ''} /><button class="primary" ${g?.running ? 'disabled' : ''}>Ask</button></form>`;
}
function viewAnswers(): string {
  const p = S.poll, info = S.info!;
  const saved = new Set(S.examples.polls.map((q) => q.toLowerCase()));
  const ideas = [...new Set([...S.examples.polls, ...(POLL_IDEAS[info.id] ?? ['Will this change how you get to work?', 'Is this rule fair to people like you?'])])].slice(0, 4);
  const ask = `<form class="askbox" data-form="poll"><input id="pollq" placeholder="Ask all ${info.personas.length} ${popWord()} a yes/no question" ${S.busy.poll ? 'disabled' : ''} /><button class="primary" ${S.busy.poll ? 'disabled' : ''}>Ask</button></form>
    <div class="ideas">${ideas.map((q) => `<button class="idea" data-poll="${esc(q)}" ${S.busy.poll ? 'disabled' : ''}><span>${esc(q)}</span>${speed(saved.has(q.toLowerCase()), '~30 s')}</button>`).join('')}</div>${S.pollErr ? `<p class="errline">${esc(S.pollErr)}</p>` : ''}`;
  if (!p) return `<p class="lede2">Put one yes/no question to every named ${popWord().slice(0, -1)}. Each answers in their own words; the answers colour the map.</p>${ask}`;
  const ans = Object.values(p.answers);
  const grp = (k: string, t: string) => { const a = ans.filter((x) => x.answer === k); return a.length ? `<h3 class="sub">${t} <span class="mute">${a.length}</span></h3>${a.slice(0, 30).map(answerRow).join('')}` : ''; };
  return `<div class="pq">“${esc(p.question)}”</div>${answerBar(ans)}<p class="prov">${ans.length} of ${info.personas.length} answered${p.running ? ', more coming…' : ` · ${esc(short(p.model))}${p.cached ? ' · saved' : ''}`}</p>
    <div class="links"><button data-act="pollmap" class="morelink ${S.view === 'poll' ? 'on' : ''}">${S.view === 'poll' ? 'Showing answers on the map' : 'Show answers on the map'} <span>→</span></button></div>
    ${grp('yes', 'Yes')}${grp('unsure', 'Unsure')}${grp('no', 'No')}<h3 class="sub">Ask another</h3>${ask}`;
}
function viewLaw(): string {
  const lead = S.leadSet.B ?? S.compiled.B;
  if (!lead) return S.busy.compile ? `<p class="lede2">${esc(short(S.models.lead))} is writing both versions as one JavaScript function, <code>evaluate(resident, situation, version)</code>. Every rule must quote the source word for word.</p>` : `<div class="btns"><button class="primary" data-act="run">Read the law and run it</button></div>`;
  const nVer = Object.keys(S.leadSet).length || 2;
  const changed = lead.rules.filter((r) => r.versions.length < nVer), same = lead.rules.filter((r) => r.versions.length >= nVer);
  return `<p class="lede2">${esc(lead.summary)}</p>${trustChips(Object.values(S.leadSet))}
    <div class="links">${more('code', `The program, ${lead.code.split('\n').length} lines`)}${more('replay', 'Replay the run')}${S.info!.versions.map((v) => `<button class="morelink" data-doc="${v.id}">${esc(v.label)} text <span>→</span></button>`).join('')}</div>
    <h3 class="sub">Changed in ${esc(verLabel('B'))} <span class="mute">${changed.length}</span></h3>${changed.map((r) => ruleRow(r, nVer)).join('')}
    <details class="more"><summary>${same.length} rules the same in both</summary>${same.map((r) => ruleRow(r, nVer)).join('')}</details>`;
}
function viewChange(): string {
  const info = S.info!;
  const saved = new Map(S.examples.changes.map((c) => [c.text.trim(), c.saved]));
  const ideas: { label: string; text: string }[] = [];
  if (S.swarm.result?.synthesis.amendmentText) ideas.push({ label: 'The amendment the interviews suggested', text: S.swarm.result.synthesis.amendmentText });
  for (const t of SUGGEST[info.id] ?? []) ideas.push({ label: t, text: t });
  ideas.sort((x, y) => Number(saved.get(y.text.trim()) ?? false) - Number(saved.get(x.text.trim()) ?? false));
  const cur = S.amendment.trim();
  let res = '';
  if (S.compiled.C) {
    const g = agg('B', 'C')!, d = delta('B', 'C'), people = changedPeople('B', 'C');
    res = `<h3 class="sub">Your version against ${esc(verLabel('B'))}</h3>${popBar(d.worse, d.better, g.n)}
      ${d.money ? `<p class="bigline"><b class="${d.money < 0 ? 'bad' : 'ok'}">${inrK(d.money)}</b> ${d.money < 0 ? 'lost' : 'gained'}, ${esc(info.moneyUnit)}</p>` : ''}
      ${trustChips([S.compiled.C], false)}
      <h3 class="sub">What moves</h3>${dumbbells('B', 'C', 4)}
      <div class="links"><button data-act="cmap" class="morelink ${S.view === 'C' ? 'on' : ''}">${S.view === 'C' ? 'Showing your version on the map' : 'Show your version on the map'} <span>→</span></button>${more('replayc', 'Replay the run')}</div>
      ${people.slice(0, 6).map((p) => personRow(p, 'B', 'C')).join('')}`;
  }
  return `<p class="lede2">Write a change in plain words. It is added to ${esc(verLabel('B'))} as an amendment, compiled into the same program and run on everyone again.</p>
    <textarea id="amend" rows="3" placeholder="e.g. ${esc(SUGGEST[info.id]?.[1] ?? SUGGEST[info.id]?.[0] ?? 'Exempt people over 70 from this rule.')}">${esc(S.amendment)}</textarea>
    <div class="btns"><button class="primary" data-act="patch" ${S.busy.patch || !cur ? 'disabled' : ''}>${S.busy.patch ? 'Compiling…' : 'Compile and run it'}</button>${cur ? speed(!!saved.get(cur), '~40 s') : ''}</div>
    <div class="ideas">${ideas.slice(0, 3).map((x) => `<button class="idea" data-amend="${esc(x.text)}"><span>${esc(x.label)}</span>${speed(!!saved.get(x.text.trim()), '~40 s')}</button>`).join('')}</div>
    ${res}
    <div class="links">${more('docver', 'Upload another version of this law')}${more('docnew', 'Upload a different law')}</div>`;
}
function viewTrust(): string {
  const vs = S.info!.versions.map((v) => v.id);
  if (!S.def!.golden.length) return `<p class="lede2">This document arrived at run time, so nobody wrote test cases for it. A second model can compile it independently; every disagreement points at a clause they read differently.</p>${trustChips(Object.values(S.leadSet), false)}${inspectCross()}`;
  const total = S.def!.golden.length;
  const score = (by: Record<string, Compiled | undefined>) => { const cs = vs.map((v) => by[v]).filter(Boolean) as Compiled[]; if (!cs.length) return null; const gp = cs.reduce((s, c) => s + (c.golden?.passed ?? 0), 0), gt = cs.reduce((s, c) => s + (c.golden?.total ?? 0), 0); return { gp, gt, model: cs[0].model }; };
  const models: [string, Record<string, Compiled | undefined>, boolean][] = [[S.models.lead, Object.keys(S.leadSet).length ? S.leadSet : S.compiled, true], ...S.models.baselines.map((m) => [m, S.baseline[m] ?? {}, false] as [string, Record<string, Compiled | undefined>, boolean])];
  const bars = models.map(([m, by, lead]) => {
    const s = score(by);
    if (!s) return `<button class="mrow2" data-gap="${esc(m)}" ${S.busy.gap ? 'disabled' : ''}><span>${esc(short(m))}</span><i></i><em class="mute">run ${speed(false, '~2 min')}</em></button>`;
    const r = s.gt ? s.gp / s.gt : 0;
    return `<button class="mrow2 ${lead ? 'lead' : ''} ${S.gapModel === m ? 'on' : ''}" ${lead ? 'disabled' : `data-gap="${esc(m)}"`}><span>${esc(short(s.model || m))}${lead ? ' <small>this run</small>' : ''}</span><i><b class="${r === 1 ? 'b' : r >= 0.8 ? 'a' : 'w'}" style="width:${Math.max(3, r * 100)}%"></b></i><em>${s.gp}/${s.gt}</em></button>`;
  }).join('');
  const gm = S.gapModel && S.baseline[S.gapModel]?.B ? S.gapModel : null;
  return `<p class="lede2">Every model got the same documents and prompt. Each program is scored on ${total} hand-written legal test cases whose answer follows from the cited clause.</p>
    ${bars}
    ${gm ? `<div class="links"><button data-act="showgap" class="morelink ${S.showGap ? 'on' : ''}">${S.showGap ? `Ringing the ${gapSet().size} people ${esc(short(gm))} gets wrong` : `Ring the people ${esc(short(gm))} gets wrong`} <span>→</span></button></div>` : ''}
    ${inspectCases()}`;
}

function inspectCases(): string {
  const vs = S.info!.versions.map((v) => v.id);
  const fmtE = (e: { flags?: Record<string, boolean>; amounts?: Record<string, number> }) => [...Object.entries(e.flags ?? {}).map(([k, v]) => `${S.info!.flagLabels[k] ?? k}: ${v ? 'yes' : 'no'}`), ...Object.entries(e.amounts ?? {}).map(([k, v]) => `${S.info!.amountLabels[k] ?? k}: ₹${Math.round(v).toLocaleString('en-IN')}`)].join(', ');
  type Res = { label: string; why: string; expected: { flags?: Record<string, boolean>; amounts?: Record<string, number> }; got: { status: string; flags: Record<string, boolean>; amounts: Record<string, number> } };
  const gotE = (r: Res) => r.got.status === 'error' ? 'a runtime error' : fmtE({ flags: Object.fromEntries(Object.keys(r.expected.flags ?? {}).map((k) => [k, !!r.got.flags[k]])), amounts: Object.fromEntries(Object.keys(r.expected.amounts ?? {}).map((k) => [k, Number(r.got.amounts?.[k] ?? NaN)])) });
  const failCard = (v: string, r: Res) => `<div class="case"><b>${esc(verLabel(v))}:</b> ${esc(r.label)}<div class="eff">Expected ${esc(fmtE(r.expected))}. ${esc(r.why)}</div><div class="eff bad">Got ${esc(gotE(r))}</div></div>`;
  const gm = S.gapModel;
  const fails = gm ? vs.flatMap((v) => (S.baseline[gm]?.[v]?.golden?.results ?? []).filter((r) => !r.pass).map((r) => ({ v, r }))) : [];
  const leadFails = vs.flatMap((v) => ((S.leadSet[v] ?? S.compiled[v])?.golden?.results ?? []).filter((r) => !r.pass).map((r) => ({ v, r })));
  return `${fails.length ? `<details class="more"><summary>The ${fails.length} cases ${esc(short(gm!))} gets wrong</summary>${fails.map(({ v, r }) => failCard(v, r)).join('')}</details>` : ''}
    ${leadFails.length ? `<details class="more"><summary>Where ${esc(short(S.models.lead))} misses</summary>${leadFails.map(({ v, r }) => failCard(v, r)).join('')}</details>` : ''}${inspectCross()}`;
}
function inspectCross(): string {
  const x = S.cross;
  const crossOpts = [...new Set([S.models.worker, ...S.models.baselines])];
  const ordered = [...crossOpts.filter((m) => S.cachedCrossModels.includes(m)), ...crossOpts.filter((m) => !S.cachedCrossModels.includes(m))];
  return `<h3 class="sub">A second, independent compile</h3>
    <div class="seg">${ordered.map((m) => `<button data-cross="${esc(m)}" class="${x?.other === m ? 'on' : ''}" ${S.busy.cross ? 'disabled' : ''}>${esc(short(m))} ${speed(S.cachedCrossModels.includes(m), '~1 min')}</button>`).join('')}</div>
    ${x ? `${x.versions.map((v) => `<div class="acc"><div><span>${esc(verLabel(v.version))}, same outcome</span><i><b class="${v.statusAgree === v.n ? 'b' : 'a'}" style="width:${(v.statusAgree / v.n) * 100}%"></b></i><em>${pct(v.statusAgree, v.n)}</em></div></div>`).join('')}
      ${x.disagreements.length ? `<h3 class="sub">Where they disagree</h3>${x.disagreements.slice(0, 10).map((d) => `<div class="case" data-pick="${esc(d.personaId)}"><b>${esc(d.name)}</b> · ${esc(verLabel(d.version))}<div class="eff">${esc(short(x.lead))}: ${esc(d.lead)}</div><div class="eff warn">${esc(short(x.other))}: ${esc(d.other)}</div></div>`).join('')}` : `<p class="hint">Both programs agree on every named resident.</p>`}` : ''}`;
}

function studioProgress(): string {
  const st = S.studio;
  const stages: [string, string, string][] = [
    ['design', 'Reading your document and designing its residents', 'live · ~1 min'],
    ['population', 'Generating the population', 'seconds'],
    ['compile', 'Compiling the law, every rule quoted', 'live · ~1 min'],
    ['run', 'Running it on everyone', 'seconds'],
  ];
  const at = stages.findIndex(([k]) => k === st.stage);
  return `<div class="studio"><b>Building your scenario</b>${stages.map(([k, t, d], i) => `<div class="stg ${i < at ? 'done' : i === at ? 'run' : ''}"><em>${i < at ? CHECK : i === at ? '<span class="spin dark"></span>' : i + 1}</em><span>${t}</span><small>${d}</small></div>${k === 'population' && st.fields.length ? `<div class="fields">${st.fields.slice(0, 16).map((f) => `<span class="chip">${esc(human(f))}</span>`).join('')}</div>` : ''}`).join('')}</div>`;
}

const POLL_IDEAS: Record<string, string[]> = {
  'delhi-grap': ['If parking fees doubled, would you take the metro instead?', 'Would you buy a CNG or electric vehicle in the next year?', 'Will you work from home on Stage IV days?'],
  'india-budget': ['Will you switch to the new tax regime next year?', 'Will you spend the tax you save rather than invest it?', 'Do you think the new slabs are fair to people like you?'],
};
/** Suggestions for the examples built from official documents in Scenario Studio, matched by title like their questions. */
const STUDIO_IDEAS: [RegExp, { polls: string[]; group: string; changes: string[] }][] = [
  [/GST/i, { polls: ['Will you buy something big now that GST is lower?', 'Have prices in your shops actually come down?', 'Is the 40% rate on cigarettes and sugary drinks fair?'], group: 'Are prices really lower where you shop?', changes: ['Apparels and footwear of sale value up to Rs.5,000 attract GST at 5%.', 'Aerated water and caffeinated beverages attract GST at 18%.'] }],
  [/Labour Codes/i, { polls: ['Will the new codes change your take-home pay?', 'Do you have a written appointment letter today?', 'Would you take a fixed-term job that pays gratuity after one year?'], group: 'Will the new Labour Codes make your job more secure?', changes: ['Gig and platform workers are entitled to the minimum wage for every hour they are logged in on an aggregator platform.', 'Fixed-term employees become eligible for gratuity after six months of continuous service.'] }],
  [/odd-even/i, { polls: ['Would you take the Metro on your restricted days?', 'Would you buy a second car to get around odd-even?', 'Should two-wheelers be covered too?'], group: 'How will you get to work on your restricted days?', changes: ['The exemption for women only vehicles shall not apply.', 'These restrictions shall also apply to two-wheeled motor vehicles.'] }],
  [/Electric Vehicles/i, { polls: ['Will you buy an electric vehicle in the next two years?', 'Do you need a charger at home before you switch?', 'Is ending new petrol two-wheeler registrations from 2028 fair?'], group: 'Would you switch to an electric vehicle under the new policy?', changes: ['The purchase incentive for electric two-wheelers is Rs. 10,000 per kWh, up to Rs. 30,000, in every year of the policy.', 'Only electric two-wheelers may be newly registered in Delhi from 01.04.2030.'] }],
  [/gaming/i, { polls: ['Did you play money games online before the ban?', 'Will you move to an offshore app or a VPN?', 'Should skill games like rummy be allowed for money?'], group: 'What will people do now that money gaming is banned?', changes: ['An online game of skill in which a player stakes no more than Rs. 500 a day is not an online money game.', 'Any person who plays an online money game shall be liable to a penalty which may extend to ten thousand rupees.'] }],
  [/Unified Pension/i, { polls: ['Will you switch from NPS to UPS?', 'Is a guaranteed pension worth giving up market returns?', 'Will you complete 25 years of service?'], group: 'Should government employees choose UPS or stay in NPS?', changes: ['The assured pension is payable after a minimum qualifying service of 20 years.', 'The assured minimum pension is Rs. 15,000 per month.'] }],
  [/RAM G|rural jobs/i, { polls: ['Will 125 days of work change your household income?', 'Does a pause in peak farming season hurt you?', 'Would you rather work your own field or build a village asset?'], group: 'Is guaranteed rural work enough to stay in the village?', changes: ['The guarantee is 150 days of wage employment for every rural household in every financial year.', 'No pause in work may be notified during the peak sowing and harvesting season.'] }],
  [/PM-KISAN/i, { polls: ['What will you spend your PM-KISAN money on?', 'Is ₹6,000 a year enough to change how you farm?', 'Should tenant farmers get it too?'], group: 'Should PM-KISAN reach tenant farmers too?', changes: ['Tenant farmers cultivating land under a written lease are eligible for the benefit.', 'The benefit is Rs. 10,000 per year, paid in three equal instalments.'] }],
];
function registerStudioIdeas() {
  for (const s of S.scenarios) {
    const hit = STUDIO_IDEAS.find(([re]) => re.test(s.title));
    if (!hit || POLL_IDEAS[s.id]) continue;
    POLL_IDEAS[s.id] = hit[1].polls; GROUP_IDEAS[s.id] = hit[1].group; SUGGEST[s.id] = hit[1].changes;
  }
}
const ASK_IDEAS = ['What will you do differently now?', 'How does this change your month?', 'What would make this rule fair to you?'];
const GROUP_IDEAS: Record<string, string> = { 'delhi-grap': 'How will you keep working on Stage IV days?', 'india-budget': 'Will this change how you spend or save?' };
const groupIdea = () => GROUP_IDEAS[S.info!.id] ?? 'How does this change things for people like you?';
const groupSaved = (sector: string, q: string) => S.examples.groups.some((g) => g.sector === sector && g.question.trim().toLowerCase() === q.trim().toLowerCase());
/** Sectors with at least two named residents, the most affected first: the groups a visitor can talk to. */
function talkableSectors(): string[] {
  const g = agg('A', 'B'), info = S.info!;
  if (!g) return [];
  return groupBy(g, sectorOf).filter((x) => info.personas.filter((p) => sectorOf(p) === x.label).length >= 2).sort((a, b) => shareOf(b) - shareOf(a)).map((x) => x.label);
}
/** Everything the page suggests for this scenario at its default setting, so it can be saved once and replay for every visitor. */
function seedPlan() {
  const id = S.info!.id;
  return {
    polls: POLL_IDEAS[id] ?? [],
    asks: changedPeople('A', 'B').slice(0, 2).flatMap((p) => ASK_IDEAS.map((q) => ({ personaId: p.id, question: q }))),
    groups: talkableSectors().slice(0, 3).map((sector) => ({ sector, question: groupIdea() })),
    changes: SUGGEST[id] ?? [],
  };
}

/** Event wiring shared by the side panel and anything else that renders these controls. */
function wirePanel(el: HTMLElement) {
  el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => { if (!b.classList.contains('ic')) b.onclick = () => openTab(b.dataset.tab as Tab, false); });
  el.querySelectorAll<HTMLButtonElement>('[data-doc]').forEach((b) => (b.onclick = () => { S.docVer = b.dataset.doc!; S.tab = 'doc'; render(); }));
  el.querySelectorAll<HTMLElement>('[data-pick]').forEach((b) => (b.onclick = () => pick(b.dataset.pick!)));
  el.querySelectorAll<HTMLButtonElement>('[data-rule]').forEach((b) => (b.onclick = () => openRule(b.dataset.rule!, b.dataset.ver!)));
  el.querySelectorAll<HTMLElement>('[data-focus]').forEach((b) => (b.onclick = () => setFocus(b.dataset.fkey as CutKey, b.dataset.focus!)));
  el.querySelectorAll<HTMLElement>('[data-loop]').forEach((b) => (b.onclick = () => {
    const l = S.swarm.result!.synthesis.loopholes[Number(b.dataset.loop)];
    const states: Record<string, BeaconState> = {};
    for (const p of S.info!.personas) states[p.id] = l.personaIds.includes(p.id) ? { color: '#ffa62b', intensity: 1, pulse: true } : { color: '#94a0b4', intensity: 0.12 };
    S.scene?.setBeaconStates(states, 500);
    el.querySelectorAll('[data-loop]').forEach((x) => x.classList.toggle('on', x === b));
  }));
  el.querySelectorAll<HTMLButtonElement>('[data-gap]').forEach((b) => (b.onclick = () => void runGap(b.dataset.gap!)));
  el.querySelectorAll<HTMLButtonElement>('[data-cross]').forEach((b) => (b.onclick = () => void runCross(false, b.dataset.cross!)));
  el.querySelectorAll<HTMLButtonElement>('[data-poll]').forEach((b) => (b.onclick = () => void runPoll(b.dataset.poll!)));
  el.querySelectorAll<HTMLButtonElement>('[data-group]').forEach((b) => (b.onclick = () => { S.groupSector = b.dataset.group!; S.tab = 'group'; render(); (document.getElementById('groupq') as HTMLInputElement | null)?.focus(); }));
  el.querySelectorAll<HTMLButtonElement>('[data-groupask]').forEach((b) => (b.onclick = () => void runGroup(b.dataset.groupask!, groupIdea())));
  el.querySelectorAll<HTMLButtonElement>('[data-groupsel]').forEach((b) => (b.onclick = () => { S.groupSector = b.dataset.groupsel!; if (S.group && S.group.sector !== S.groupSector) S.group = null; render(); (document.getElementById('groupq') as HTMLInputElement | null)?.focus(); }));
  el.querySelectorAll<HTMLButtonElement>('[data-amend]').forEach((b) => (b.onclick = () => { S.amendment = b.dataset.amend!; render(); (document.getElementById('amend') as HTMLTextAreaElement | null)?.focus(); }));
  const pf = el.querySelector<HTMLFormElement>('[data-form="poll"]');
  if (pf) pf.onsubmit = (e) => { e.preventDefault(); const v = (document.getElementById('pollq') as HTMLInputElement).value.trim(); if (v) void runPoll(v); };
  const gf = el.querySelector<HTMLFormElement>('[data-form="group"]');
  if (gf) gf.onsubmit = (e) => { e.preventDefault(); const v = (document.getElementById('groupq') as HTMLInputElement).value.trim(); if (v) void runGroup(S.group?.sector ?? S.groupSector ?? topSector(), v); };
  const am = el.querySelector<HTMLTextAreaElement>('#amend');
  if (am) am.oninput = () => { const had = !!S.amendment.trim(); S.amendment = am.value; if (had !== !!am.value.trim()) { const pos = am.selectionStart; renderDrawer(); const a2 = document.getElementById('amend') as HTMLTextAreaElement; a2.focus(); a2.setSelectionRange(pos, pos); } };
  const acts: Record<string, () => void> = {
    run: () => void compileBoth(false),
    code: () => { S.tab = 'code'; S.focusRule = null; render(); },
    replay: () => void execute('A', 'B'),
    replayc: () => void execute('B', 'C'),
    replayop: () => void executeOpinion(),
    swarm: () => void runSwarm(false),
    swarmlive: () => void runSwarm(true),
    opmap: () => { S.view = S.view === 'opinion' ? 'delta' : 'opinion'; paintScene(); render(); },
    pollmap: () => { S.view = S.view === 'poll' ? 'delta' : 'poll'; paintScene(); render(); },
    cmap: () => { S.view = S.view === 'C' ? 'delta' : 'C'; paintScene(); render(); },
    talk: () => talk(),
    patch: () => void runPatch(),
    tryfix: () => { S.amendment = S.swarm.result?.synthesis.amendmentText ?? ''; S.tab = 'change'; render(); },
    docver: () => openDoc('version'),
    docnew: () => openDoc('new'),
    showgap: () => { S.showGap = !S.showGap; paintScene(); render(); },
  };
  el.querySelectorAll<HTMLElement>('[data-act]').forEach((b) => (b.onclick = () => acts[b.dataset.act!]?.()));
}

/** Cheap in-place update while a run is sweeping the map: only the cards and the legend. */
function updateLive() { renderStrip(); renderMapTools(); }

// ── story mode: an optional tour, never required ──

interface Step { tab: Tab | null; title: string; text: () => string; enter?: () => Promise<void> | void }
const STEPS: Step[] = [
  { tab: 'law', title: 'The law, as code', text: () => { const l = S.leadSet.B; const n = new Set(Object.values(S.leadSet).flatMap((c) => c.rules.map((r) => r.id))).size; return l ? `${short(l.model)} compiled both versions into one program: ${n} rules, each quoted word for word from the official text.` : 'Compiling…'; } },
  { tab: 'impact', title: 'Run on everyone', text: () => { const d = delta('A', 'B'); return `Executed on ${S.def!.crowd.length.toLocaleString()} synthetic ${popWord()}: ${d.worse.toLocaleString()} worse off, ${d.better.toLocaleString()} better off.`; }, enter: () => { S.view = 'delta'; paintScene(); } },
  { tab: 'sectors', title: 'Which sectors carry it', text: () => { const g = agg('A', 'B'); const s = g ? groupBy(g, sectorOf).sort((a, b) => shareOf(b) - shareOf(a))[0] : null; return s ? `${s.label}: ${pctTxt(shareOf(s))} of its people change outcome. Click any sector to see only it on the map.` : ''; } },
  { tab: 'income', title: 'Who pays', text: () => { const g = agg('A', 'B'); return g ? burdenLine(g).text : ''; } },
  { tab: 'places', title: 'Where', text: () => { const g = agg('A', 'B'); const u = g ? groupBy(g, CUT.unit.key).sort((a, b) => shareOf(b) - shareOf(a))[0] : null; return u ? `${u.label} is hit hardest. Block height on the map is the share affected.` : ''; } },
  { tab: 'voices', title: 'Ask the residents', text: () => { const rs = Object.values(S.swarm.reactions); return rs.length ? `${rs.length} interviewed by AI agents, one per ${unitName()}: ${rs.filter((r) => r.stance === 'oppose').length} oppose, ${rs.filter((r) => r.stance === 'support').length} support.` : 'AI agents are interviewing the residents…'; }, enter: async () => { if (!S.swarm.result) await runSwarm(false); } },
  { tab: 'loopholes', title: 'The loopholes', text: () => `${S.swarm.result?.synthesis.loopholes.length ?? 0} ways residents say they will work around it. Click one to light them up.` },
  { tab: 'change', title: 'Change it', text: () => S.compiled.C ? `Your amendment, compiled and run again: ${delta('B', 'C').better.toLocaleString()} better off, ${delta('B', 'C').worse.toLocaleString()} worse off.` : 'Write a change in plain words and run it again.', enter: async () => { const c = S.examples.changes.find((x) => x.saved); if (c && !S.compiled.C) { S.amendment = c.text; await runPatch(); } } },
  { tab: 'trust', title: 'Can you trust it?', text: () => `Same documents, other models, ${S.def!.golden.length} legal test cases. ${trustAnswer()} for this run.` },
];
async function storyGo(i: number) {
  if (i < 0 || i >= STEPS.length) { stopStory(); return; }
  S.story = i; S.cmdOpen = false;
  const st = STEPS[i];
  if (!S.compiled.B) await compileBoth(false);
  S.tab = st.tab; render();
  await st.enter?.();
  if (S.story === i) { S.tab = st.tab; render(); }
}
function stopStory() { S.story = -1; render(); }
function renderStory() {
  const el = $('story');
  if (S.story < 0 || S.home) { el.className = ''; el.innerHTML = ''; return; }
  const st = STEPS[S.story];
  el.className = 'show';
  el.innerHTML = `<span class="sn">${S.story + 1}/${STEPS.length}</span><div><b>${esc(st.title)}</b><span>${esc(st.text())}</span></div>
    <button id="stprev" ${S.story === 0 ? 'disabled' : ''}>‹</button><button class="primary" id="stnext">${S.story === STEPS.length - 1 ? 'Done' : 'Next ›'}</button><button class="x" id="stx">×</button>`;
  $('stprev').onclick = () => void storyGo(S.story - 1);
  $('stnext').onclick = () => void storyGo(S.story + 1);
  $('stx').onclick = stopStory;
}

// ── map toolbar: what the colours mean, and which version you are looking at ──

function renderMapTools() {
  const el = $('maptools');
  if (!S.info || S.home || S.busy.studio) { el.className = ''; el.innerHTML = ''; return; }
  el.className = 'show';
  const info = S.info, ready = !!S.compiled.B;
  const dot = (c: string, l: string, ring = false) => `<span><i style="${ring ? `background:transparent;box-shadow:0 0 0 2px ${c} inset` : `background:${c}`}"></i>${l}</span>`;
  const vb = (v: View, l: string) => `<button data-view="${v}" class="${S.view === v ? 'on' : ''}">${l}</button>`;
  const legend = !ready ? dot('#94a0b4', `${S.def?.crowd.length.toLocaleString()} synthetic ${popWord()}, waiting for the law`)
    : S.view === 'opinion' ? dot('#34d399', 'would support') + dot('#f5b83d', 'mixed') + dot('#ff4d5e', 'would oppose')
    : S.view === 'poll' ? dot('#34d399', 'yes') + dot('#f5b83d', 'unsure') + dot('#ff4d5e', 'no')
    : isDelta() ? dot('#ff4d5e', 'worse off') + dot('#34d399', 'better off') + dot('#94a0b4', 'no change')
    : Object.entries(STATUS_COLOR).filter(([k]) => info.smog || info.studio || k !== 'exempt').map(([k, c]) => dot(c, k)).join('');
  el.innerHTML = `${ready ? `<div class="seg2">${vb('A', 'Before')}${vb('B', 'After')}${vb('delta', 'What changed')}${S.compiled.C ? vb('C', 'Version C') : ''}${S.opinion ? vb('opinion', 'Opinion') : ''}${S.poll ? vb('poll', 'Answers') : ''}</div>` : ''}
    ${S.focus ? `<button class="focuschip" id="clearfocus" title="Show everyone again">Only ${esc(cap1(S.focus.label))} <span>×</span></button>` : ''}
    <div class="legend">${legend}${S.showGap && S.gapModel ? dot('#0f766e', `${esc(short(S.gapModel))} differs`, true) : ''}</div>
    <button class="iconbtn" id="resetcam" title="Reset the camera" aria-label="Reset camera"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5"/></svg></button>`;
  el.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => (b.onclick = () => { S.view = b.dataset.view as View; paintScene(); render(); }));
  $('resetcam').onclick = () => S.scene?.resetCamera(900);
  const cf = document.getElementById('clearfocus');
  if (cf) cf.onclick = () => setFocus(S.focus!.key, S.focus!.label);
}

// ── the inspector: one person, one rule, the program, or the source text ──

function outcomeBox(title: string, p: Persona, o?: Outcome): string {
  if (!o) return `<div><h4>${esc(title)}</h4><span class="mute">not compiled</span></div>`;
  const im = S.def!.impact(p, o);
  const flags = Object.entries(o.flags).filter(([, v]) => v).map(([k]) => `<span class="chip">${esc(S.info!.flagLabels[k] ?? k)}</span>`).join('');
  return `<div><h4>${esc(title)}</h4><span class="badge ${o.status}">${o.status}</span><div class="chips" style="margin:6px 0 0">${flags}</div>
    ${im.moneyINR ? `<div class="eff money ${im.moneyINR < 0 ? 'bad' : 'ok'}">${inr(im.moneyINR)} ${esc(S.info!.moneyUnit)}</div>` : ''}
    ${o.effects.map((e) => `<div class="eff"><button class="rid" data-rule="${esc(e.ruleId)}" data-ver="${esc(title[0])}">${esc(e.ruleId)}</button>${esc(e.text)}</div>`).join('')}</div>`;
}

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
/** Whether a change in an amount is good for the resident: the law's money amount by its sign; other amounts are costs unless a studio law says otherwise. */
function amountTone(k: string, a: number, b: number): string {
  const m = S.info?.studio?.money;
  if (m && m.amount === k) return (b - a) * m.sign > 0 ? 'ok' : 'bad';
  if (S.info?.studio) return '';
  return b < a ? 'ok' : 'bad';
}
function compareBlock(p: Persona, va: string, vb: string, given?: { a?: Outcome; b?: Outcome }): string {
  const oa = given ? given.a : outcomeOf(cv(va, vb), p.id), ob = given ? given.b : outcomeOf(cv(vb, va), p.id);
  if (!oa || !ob) return `<div class="cmp">${outcomeBox(`${va} · before`, p, oa)}${outcomeBox(`${vb} · after`, p, ob)}</div>`;
  const ta = new Set(oa.effects.map((e) => normT(e.text))), tb = new Set(ob.effects.map((e) => normT(e.text)));
  const added = ob.effects.filter((e) => !ta.has(normT(e.text))), gone = oa.effects.filter((e) => !tb.has(normT(e.text))), same = ob.effects.filter((e) => ta.has(normT(e.text)));
  const fl = S.info!.flagLabels, al = S.info!.amountLabels;
  const flagsNew = Object.keys(ob.flags).filter((k) => ob.flags[k] && !oa.flags[k]), flagsGone = Object.keys(oa.flags).filter((k) => oa.flags[k] && !ob.flags[k]);
  const amts = Object.keys(ob.amounts).filter((k) => oa.amounts[k] !== undefined && oa.amounts[k] !== ob.amounts[k]);
  const ia = S.def!.impact(p, oa), ib = S.def!.impact(p, ob);
  const changed = differs(oa, ob) || added.length > 0 || gone.length > 0;
  const eff = (e: { ruleId: string; text: string }, v: string) => `<div class="eff"><button class="rid" data-rule="${esc(e.ruleId)}" data-ver="${v}">${esc(e.ruleId)}</button>${esc(e.text)}</div>`;
  const rupee = (n: number) => `${n < 0 ? '−' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
  return `<div class="diff ${changed ? 'changed' : ''}">
    <div class="diffhd">${oa.status !== ob.status ? `<span class="badge ${oa.status}">${oa.status}</span><span class="arrow">→</span><span class="badge ${ob.status}">${ob.status}</span>` : `<span class="badge ${ob.status}">${ob.status}</span><span class="mute">${changed ? 'in both, details change' : 'same in both versions'}</span>`}
      ${ia.moneyINR !== ib.moneyINR ? `<b class="money ${ib.moneyINR < ia.moneyINR ? 'bad' : 'ok'}" style="margin-left:auto">${inr(ib.moneyINR - ia.moneyINR)} ${esc(S.info!.moneyUnit)}</b>` : ''}</div>
    ${flagsNew.length || flagsGone.length ? `<div class="chips" style="margin:10px 0 0">${flagsNew.map((k) => `<span class="chip new">+ ${esc(fl[k] ?? k)}</span>`).join('')}${flagsGone.map((k) => `<span class="chip gone">${esc(fl[k] ?? k)}</span>`).join('')}</div>` : ''}
    ${amts.map((k) => `<div class="eff">${esc(al[k] ?? k)}: <span class="mute money">${rupee(oa.amounts[k])}</span> → <b class="money ${amountTone(k, oa.amounts[k], ob.amounts[k])}">${rupee(ob.amounts[k])}</b></div>`).join('')}
    ${added.length ? `<div class="dsec new">New in ${vb === 'C' ? 'version C' : 'the new version'}</div>${added.map((e) => eff(e, vb)).join('')}` : ''}
    ${gone.length ? `<div class="dsec gone">No longer applies</div><div class="was">${gone.map((e) => eff(e, va)).join('')}</div>` : ''}
    ${same.length ? `<details><summary>${same.length === 1 ? '1 rule applies' : `${same.length} rules apply`} the same way in both</summary>${same.map((e) => eff(e, vb)).join('')}</details>` : ''}</div>`;
}

// ── you: the visitor describes themselves and the same compiled law runs on them ──

interface MeState { baseId: string; p: Persona; res: Record<string, Outcome> | null; runKey: string; running: boolean; err: string }
interface MeField { path: string; label: string; kind: 'bool' | 'num' | 'sel' | 'text'; options?: string[] }
const SHARE_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>';
const ME_FIRST = ['age', 'gender', 'occupation', 'archetype', 'monthlyIncomeINR', 'group', 'residesIn', 'state', 'locality'];
const ME_SKIP = new Set(['id', 'name', 'lon', 'lat']);
const getPath = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined), o);
function setPath(o: Record<string, unknown>, path: string, v: unknown) {
  const ks = path.split('.');
  let cur = o;
  for (const k of ks.slice(0, -1)) { if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {}; cur = cur[k] as Record<string, unknown>; }
  cur[ks.at(-1)!] = v;
}
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

const meFieldMemo = new Map<string, MeField[]>();
/** Every fact the law reads about a resident, with the kind of control that fits the values residents actually have. */
function meFields(): MeField[] {
  const id = S.info!.id;
  const hit = meFieldMemo.get(id);
  if (hit) return hit;
  const sample = [...S.info!.personas, ...S.def!.crowd.filter((_p, i) => i % 3 === 0)];
  const paths = new Set<string>();
  const walk = (o: Record<string, unknown>, pre: string) => {
    for (const [k, v] of Object.entries(o)) {
      if (!pre && ME_SKIP.has(k)) continue;
      if (v && typeof v === 'object' && !Array.isArray(v)) walk(v as Record<string, unknown>, `${pre}${k}.`);
      else if (!Array.isArray(v)) paths.add(pre + k);
    }
  };
  for (const p of sample.slice(0, 400)) walk(p as unknown as Record<string, unknown>, '');
  const out: MeField[] = [];
  for (const path of paths) {
    const vals = sample.map((p) => getPath(p, path)).filter((v) => v !== undefined && v !== null);
    if (!vals.length) continue;
    const label = human(path).replace(/^monthly income$/, 'monthly income (₹)');
    if (vals.every((v) => typeof v === 'boolean')) { out.push({ path, label, kind: 'bool' }); continue; }
    if (vals.every((v) => typeof v === 'number')) { out.push({ path, label, kind: 'num' }); continue; }
    const freq = new Map<string, number>();
    for (const v of vals) freq.set(String(v), (freq.get(String(v)) ?? 0) + 1);
    if (freq.size <= 40) out.push({ path, label, kind: 'sel', options: [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k) });
    else out.push({ path, label, kind: 'text' });
  }
  const rank = (f: MeField) => { const i = ME_FIRST.indexOf(f.path); return i >= 0 ? i : ME_FIRST.length + (f.kind === 'bool' ? 1 : 0); };
  out.sort((a, b) => rank(a) - rank(b));
  meFieldMemo.set(id, out);
  return out;
}

function meStart(id?: string) {
  const info = S.info!;
  const base = info.personas.find((p) => p.id === id) ?? (S.compiled.B ? changedPeople('A', 'B')[0] : undefined) ?? info.personas[0];
  S.me = { baseId: base.id, p: { ...clone(base), id: 'you', name: 'You' }, res: null, runKey: '', running: false, err: '' };
}

/** The pair being compared, and the one program that holds both versions. */
function mePair(): { va: string; vb: string; code: string } | null {
  if (S.view === 'C' && S.compiled.C) return { va: 'B', vb: 'C', code: S.compiled.C.code };
  const c = S.leadSet.B ?? S.compiled.B;
  return c ? { va: 'A', vb: 'B', code: c.code } : null;
}

const ME_DRIVER = `(a, fns) => {
  const evaluate = fns[0];
  if (typeof evaluate !== 'function') throw new Error('evaluate is not a function');
  const out = {};
  for (const v of a.versions) {
    try {
      const o = evaluate(JSON.parse(JSON.stringify(a.p)), JSON.parse(JSON.stringify(a.ctx)), v) || {};
      out[v] = { status: o.status || 'unaffected', flags: o.flags || {}, amounts: o.amounts || {}, effects: Array.isArray(o.effects) ? o.effects : [] };
    } catch (e) { out[v] = { status: 'unaffected', flags: {}, amounts: {}, effects: [], error: String((e && e.message) || e).slice(0, 200) }; }
  }
  return out;
}`;

let meTimer = 0;
function meSchedule(ms = 220) { clearTimeout(meTimer); meTimer = window.setTimeout(() => void runMe(), ms); }
async function runMe() {
  const me = S.me, pair = mePair();
  if (!me || !pair) return;
  const key = JSON.stringify([pair.va, pair.vb, pair.code.length, S.ctx, me.p]);
  if (key === me.runKey || me.running) return; // also after an error, so a failing profile is not retried in a loop
  me.runKey = key; me.running = true; me.err = '';
  try {
    me.res = await runSandboxed<Record<string, Outcome>>([{ code: pair.code, name: 'evaluate' }], ME_DRIVER, { p: me.p, ctx: S.ctx, versions: [pair.va, pair.vb] }, 5000);
  } catch (e) { me.err = (e as Error).message; }
  me.running = false;
  if (S.me === me && JSON.stringify([pair.va, pair.vb, pair.code.length, S.ctx, me.p]) !== key) meSchedule(0);
  if (S.tab === 'me') renderDrawer();
  renderStrip();
}

/** The headline for a result: money first, then a change of status, then any change at all. */
function meHeadline(p: Persona, oa?: Outcome, ob?: Outcome): { text: string; big: string; tone: 'bad' | 'ok' | 'neutral' } {
  if (!oa || !ob) return { text: '', big: '', tone: 'neutral' };
  const dm = S.def!.impact(p, ob).moneyINR - S.def!.impact(p, oa).moneyINR;
  const unit = S.info!.moneyUnit.trim();
  if (Math.round(dm)) return { text: `You would be ${dm > 0 ? 'better' : 'worse'} off by`, big: `${inr(dm)}${unit ? ` ${unit}` : ''}`, tone: dm > 0 ? 'ok' : 'bad' };
  if (oa.status !== ob.status) return { text: `Your status changes from ${oa.status} to`, big: ob.status, tone: ['prohibited', 'restricted'].includes(ob.status) ? 'bad' : 'ok' };
  if (differs(oa, ob)) return { text: 'Still', big: `${ob.status}, with changes`, tone: 'neutral' };
  return { text: 'Nothing changes for you:', big: ob.status === 'unaffected' ? 'unaffected' : `${ob.status} in both`, tone: 'neutral' };
}

function meResultHtml(): string {
  const me = S.me, pair = mePair();
  if (!me || !pair) return '';
  if (me.err) return `<p class="prov bad">The program stopped on this profile: ${esc(me.err)}</p>`;
  if (!me.res) return `<div class="meres wait"><span class="spin dark"></span> Running the law on you…</div>`;
  const oa = me.res[pair.va], ob = me.res[pair.vb], p = me.p;
  const h = meHeadline(p, oa, ob);
  const g = agg(pair.va, pair.vb);
  let peers = '';
  if (g) {
    let n = 0, w = 0, b = 0;
    S.def!.crowd.forEach((c, i) => { if (c.archetype === p.archetype) { n++; if (g.ch[i] === 1) w++; else if (g.ch[i] === 2) b++; } });
    if (n >= 5) peers = `<div class="mepeers"><b>${n.toLocaleString()}</b> ${popWord()} are ${esc(pretty(p.archetype).toLowerCase())} too. ${popBar(w, b, n)}</div>`;
  }
  const like = [...S.info!.personas].sort((x, y) => (x.archetype === p.archetype ? 0 : 1) - (y.archetype === p.archetype ? 0 : 1) || Math.abs(x.monthlyIncomeINR - p.monthlyIncomeINR) - Math.abs(y.monthlyIncomeINR - p.monthlyIncomeINR))[0];
  return `<div class="meres ${h.tone}"><small>${esc(h.text)}</small><b>${esc(h.big)}</b></div>
    ${compareBlock(p, pair.va, pair.vb, { a: oa, b: ob })}
    ${peers}
    <div class="btns">${like ? `<button data-pick="${like.id}">Ask ${esc(first(like.name))}, someone like you</button>` : ''}<button class="primary" id="meshare">${SHARE_ICON} Share your result</button></div>
    <p class="prov">${CHECK} Run in your browser, on the same program that ran on all ${S.def!.crowd.length.toLocaleString()} ${popWord()}. Nothing you enter leaves this page.</p>`;
}
function updateMeResult() {
  const el = document.getElementById('meresult');
  if (!el) return;
  el.innerHTML = meResultHtml();
  wirePanel(el);
  const sh = document.getElementById('meshare');
  if (sh) sh.onclick = () => { const sp = shareSpec(); if (sp) void openShare(sp); };
}

function viewMe(): string {
  if (!S.compiled.B) return viewNeedsRun();
  if (!S.me) meStart();
  const me = S.me!, info = S.info!;
  meSchedule(me.res ? 120 : 0); // reruns only if the version, setting or profile changed
  const allTypes = [...new Map(info.personas.map((p) => [p.archetype, p])).values()];
  const cur = allTypes.findIndex((p) => p.archetype === me.p.archetype);
  const types = meTypesAll ? allTypes : allTypes.filter((_p, i) => i < 7 || i === cur);
  const fields = meFields();
  const ctl = (f: MeField) => {
    const v = getPath(me.p, f.path);
    const id = `mef-${f.path}`;
    if (f.kind === 'bool') return `<label class="mef bool"><input type="checkbox" data-mef="${esc(f.path)}" ${v ? 'checked' : ''}/><span>${esc(f.label)}</span></label>`;
    const input = f.kind === 'num' ? `<input id="${esc(id)}" type="number" inputmode="numeric" data-mef="${esc(f.path)}" value="${esc(v ?? '')}" />`
      : f.kind === 'sel' ? `<select id="${esc(id)}" data-mef="${esc(f.path)}">${[...new Set([String(v ?? ''), ...f.options!])].filter(Boolean).map((o) => `<option ${o === String(v) ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
      : `<input id="${esc(id)}" data-mef="${esc(f.path)}" value="${esc(v ?? '')}" />`;
    return `<label class="mef" for="${esc(id)}"><i>${esc(f.label)}</i>${input}</label>`;
  };
  const main = fields.filter((f) => f.kind !== 'bool'), flags = fields.filter((f) => f.kind === 'bool');
  return `<p class="lede2">Start from someone like you, then change anything that isn’t true for you. The compiled law reruns on every edit.</p>
    <div class="metypes">${types.map((p) => `<button class="idea ${me.baseId === p.id ? 'on' : ''}" data-mebase="${p.id}">${esc(pretty(p.archetype))}</button>`).join('')}${allTypes.length > types.length ? `<button class="idea more" id="metypesall">+${allTypes.length - types.length} more</button>` : ''}</div>
    <div id="meresult">${meResultHtml()}</div>
    <h3 class="sub">You, as the law sees you</h3>
    <div class="meform">${main.slice(0, 10).map(ctl).join('')}</div>
    ${flags.length ? `<div class="meflags">${flags.map(ctl).join('')}</div>` : ''}
    ${main.length > 10 ? `<details class="more"><summary>${main.length - 10} more facts</summary><div class="meform">${main.slice(10).map(ctl).join('')}</div></details>` : ''}`;
}

let meTypesAll = false;
function wireMe(el: HTMLElement) {
  const ma = document.getElementById('metypesall');
  if (ma) ma.onclick = () => { meTypesAll = true; renderDrawer(); };
  el.querySelectorAll<HTMLButtonElement>('[data-mebase]').forEach((b) => (b.onclick = () => { meStart(b.dataset.mebase!); renderDrawer(); }));
  el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-mef]').forEach((inp) => {
    const on = () => {
      if (!S.me) return;
      const f = meFields().find((x) => x.path === inp.dataset.mef);
      if (!f) return;
      const v = f.kind === 'bool' ? (inp as HTMLInputElement).checked : f.kind === 'num' ? Number(inp.value || 0) : inp.value;
      const p = clone(S.me.p) as unknown as Record<string, unknown>;
      setPath(p, f.path, v);
      S.me.p = p as unknown as Persona;
      meSchedule();
    };
    inp.oninput = on; inp.onchange = on;
  });
  const sh = document.getElementById('meshare');
  if (sh) sh.onclick = () => { const sp = shareSpec(); if (sp) void openShare(sp); };
}

/** ?me= carries only what differs from the starting resident. */
function meParam(): string {
  const me = S.me!;
  const base = S.info!.personas.find((p) => p.id === me.baseId);
  const d: Record<string, unknown> = {};
  for (const f of meFields()) { const v = getPath(me.p, f.path); if (JSON.stringify(v) !== JSON.stringify(getPath(base, f.path))) d[f.path] = v; }
  return btoa(unescape(encodeURIComponent(JSON.stringify({ b: me.baseId, d })))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function meFromParam(s: string) {
  try {
    const j = JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))))) as { b: string; d: Record<string, unknown> };
    meStart(j.b);
    const p = S.me!.p as unknown as Record<string, unknown>;
    const ok = new Set(meFields().map((f) => f.path));
    for (const [k, v] of Object.entries(j.d ?? {})) if (ok.has(k) && ['string', 'number', 'boolean'].includes(typeof v)) setPath(p, k, v);
  } catch { meStart(); }
}

// ── share a finding ──

const lawName = () => niceTitle(S.info!);
const placeLabel = () => (S.info!.place === 'Delhi' ? 'Delhi-NCR' : S.info!.place);
function linkFor(extra: Record<string, string> = {}): string {
  const u = new URL(location.origin + location.pathname);
  u.searchParams.set('s', S.info!.id);
  for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
  return u.toString();
}
/** What the share button shares from the open panel, or null where there is nothing to share yet. */
function shareSpec(): ShareSpec | null {
  if (!S.info || !S.compiled.B) return null;
  const kicker = `${placeLabel()} · ${lawName()}`;
  const tab = S.tab;
  if (tab === 'me') {
    const me = S.me, pair = mePair();
    if (!me?.res || !pair) return null;
    const h = meHeadline(me.p, me.res[pair.va], me.res[pair.vb]);
    const who = `${me.p.occupation}, ${me.p.age}${me.p.monthlyIncomeINR ? `, earning ₹${Math.round(me.p.monthlyIncomeINR).toLocaleString('en-IN')} a month` : ''}`;
    const ob = me.res[pair.vb], oa = me.res[pair.va];
    const seen = new Set(oa?.effects.map((e) => normT(e.text)) ?? []);
    const eff = ob?.effects.find((e) => !seen.has(normT(e.text))) ?? ob?.effects[0];
    const rule = eff ? (S.compiled[pair.vb] ?? S.leadSet[pair.vb])?.rules.find((r) => r.id === eff.ruleId) : undefined;
    return { kicker, title: `What ${lawName()} means for me`, big: h.big, bigTone: h.tone, sub: `${h.text.replace(/:$/, '').replace(/ by$/, '')} · ${who}`, quote: eff?.text, quoteBy: eff ? `rule ${eff.ruleId}${rule ? `, ${rule.clause}` : ''}, quoted from the official text` : undefined, post: `I ran ${lawName()} on myself in Enact. ${h.text.replace(/:$/, '')} ${h.big}. Try it on yourself:`, url: linkFor({ tab: 'me', me: meParam() }) };
  }
  if (tab === 'resident' && S.selected) {
    const p = S.info.personas.find((x) => x.id === S.selected);
    if (!p) return null;
    const [va, vb] = versionPair();
    const oa = outcomeOf(cv(va, vb), p.id), ob = outcomeOf(cv(vb, va), p.id);
    const h = meHeadline(p, oa, ob);
    const r = S.swarm.reactions[p.id];
    return { kicker, title: `${p.name}, ${p.occupation} in ${p.locality}`, big: h.big, bigTone: h.tone, sub: h.text.replace(/^You would be/, 'Would be').replace(/^Your status/, 'Status').replace(/^Nothing changes for you:/, 'No change:'), quote: r?.quote, quoteBy: r ? `${first(p.name)}, synthetic resident` : undefined, post: `What ${lawName()} does to ${first(p.name)}, a ${p.occupation.toLowerCase()} in ${p.locality}:`, url: linkFor({ p: p.id }) };
  }
  if (tab === 'loopholes' && S.swarm.result) {
    const ls = S.swarm.result.synthesis.loopholes;
    const i = Math.max(0, Number(document.querySelector('#drawer [data-loop].on')?.getAttribute('data-loop') ?? 0));
    const l = ls[i];
    if (!l) return null;
    const p = S.info.personas.find((x) => l.personaIds.includes(x.id) && S.swarm.reactions[x.id]?.workaround);
    return { kicker, title: `Loophole: ${l.title}`, big: `${ls.length} loopholes`, bigTone: 'bad', sub: `${l.severity} severity · gap in ${l.clauseGap}`, quote: p ? S.swarm.reactions[p.id].workaround ?? undefined : l.mechanism, quoteBy: p ? `${first(p.name)}, ${p.occupation.toLowerCase()}` : undefined, post: `AI residents found ${ls.length} loopholes in ${lawName()}. The worst: ${l.title}.`, url: linkFor({ tab: 'loopholes' }) };
  }
  const [va, vb] = versionPair();
  const d = delta(va, vb);
  if (!d.n) return null;
  const q = questionOf(S.info);
  const money = d.money ? `${inrK(d.money)} ${S.info.moneyUnit.trim()} in total` : '';
  const voices = Object.values(S.swarm.reactions);
  const quoteR = voices.find((r) => r.stance === 'oppose') ?? voices[0];
  const qp = quoteR ? S.info.personas.find((x) => x.id === quoteR.id) : undefined;
  return {
    kicker, title: q.q, big: d.worse >= d.better ? `${d.worse.toLocaleString('en-IN')} worse off` : `${d.better.toLocaleString('en-IN')} better off`, bigTone: d.worse >= d.better ? 'bad' : 'ok',
    sub: `of ${d.n.toLocaleString('en-IN')} synthetic ${popWord()}${money ? ` · ${money}` : ''}`, bar: { worse: d.worse, better: d.better, total: d.n },
    quote: quoteR?.quote, quoteBy: qp ? `${first(qp.name)}, ${qp.occupation.toLowerCase()}` : undefined,
    post: `I ran ${lawName()} on ${d.n.toLocaleString('en-IN')} synthetic ${popWord()} in Enact: ${d.worse.toLocaleString('en-IN')} worse off, ${d.better.toLocaleString('en-IN')} better off.`,
    url: linkFor(tab && !['rule', 'code', 'doc'].includes(tab) ? { tab } : {}),
  };
}

function inspectResident(): string {
  const p = S.info!.personas.find((x) => x.id === S.selected);
  if (!p) return '';
  const [va, vb] = S.view === 'C' && S.compiled.C ? ['B', 'C'] : ['A', 'B'];
  const r = S.swarm.reactions[p.id];
  const pa = S.poll?.answers[p.id];
  const facts = profileFacts(p);
  const fact = ([k, v]: [string, string]) => `<div><i>${esc(k)}</i><b>${esc(v)}</b></div>`;
  const chat = S.chat[p.id] ?? [];
  const savedQs = new Set(S.examples.asks.filter((a) => a.personaId === p.id).map((a) => a.question.toLowerCase()));
  const ideas = [...new Set([...S.examples.asks.filter((a) => a.personaId === p.id).map((a) => a.question), ...ASK_IDEAS])].slice(0, 4);
  return `<div class="who"><span class="avatar">${esc(initials(p.name))}</span><div><h2>${esc(p.name)}, ${p.age}</h2><p>${esc(p.occupation)} · ${esc(p.locality)}</p></div></div>
    <h3 class="sub">What the change does to ${esc(first(p.name))}</h3>
    ${compareBlock(p, va, vb)}
    ${r ? `<h3 class="sub">In their words</h3><div class="quote">“${esc(r.quote)}”</div><div class="chips"><span class="chip">${r.stance}</span><span class="chip">${r.willComply ? 'will comply' : 'will not comply'}</span>${r.workaround ? `<span class="chip">${r.workaroundType}</span>` : ''}</div>${r.workaround ? `<div class="eff"><b>Plan:</b> ${esc(r.workaround)}</div>` : ''}` : ''}
    ${pa ? `<div class="eff"><b>Asked “${esc(S.poll!.question)}”:</b> ${pa.answer}. “${esc(pa.reason)}”</div>` : ''}
    <h3 class="sub">Ask ${esc(first(p.name))} something</h3>
    <div class="chat">${chat.map((m) => `<div class="cq">${esc(m.q)}</div><div class="ca ${m.pending ? 'pending' : ''} ${m.err ? 'err' : ''}">${m.a ? esc(m.a) : '<span class="spin dark"></span>'}${m.model && !m.pending && !m.err ? `<small>${esc(short(m.model))}${m.cached ? ' · saved' : ''}</small>` : ''}</div>`).join('')}</div>
    <form class="askbox" data-form="ask"><input id="askq" placeholder="Ask ${esc(first(p.name))} a question…" ${S.busy.ask ? 'disabled' : ''} /><button class="primary" ${S.busy.ask ? 'disabled' : ''}>Ask</button></form>
    <div class="ideas">${ideas.map((q) => `<button class="idea" data-ask="${esc(q)}" ${S.busy.ask ? 'disabled' : ''}>${esc(q)} ${speed(savedQs.has(q.toLowerCase()), '~10 s')}</button>`).join('')}</div>
    <h3 class="sub">The facts the law is run on</h3>
    <div class="facts">${facts.slice(0, 10).map(fact).join('')}</div>
    ${facts.length > 10 ? `<details class="more"><summary>${facts.length - 10} more</summary><div class="facts">${facts.slice(10).map(fact).join('')}</div></details>` : ''}`;
}

function inspectRule(): string {
  const v = S.compiled[S.ruleVer] ? S.ruleVer : 'B';
  const c = S.compiled[v];
  const r = c?.rules.find((x) => x.id === S.focusRule);
  if (!c || !r) return '<p class="hint">Rule not found.</p>';
  const lines = c.code.split('\n');
  const re = new RegExp(`['"\`]${r.id}['"\`]`);
  const hits = lines.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i >= 0);
  const from = Math.max(0, (hits[0] ?? 0) - 6), to = Math.min(lines.length, (hits.at(-1) ?? 0) + 7);
  const n = S.def!.crowd.length;
  return `<div class="rulehd"><span class="rid big">${esc(r.id)}</span><b>${esc(r.clause)}</b></div>
    <p class="lead">${esc(r.plain)}</p>
    <h3 class="sub">The source text it quotes</h3>
    <div class="quote">“${esc(r.quote)}”</div>
    <p class="prov ${r.quoteVerified ? 'ok' : 'bad'}">${r.quoteVerified ? `${CHECK} Found word for word in ${esc(r.versions.map(verLabel).join(' and '))}` : 'Not found in the source text'}</p>
    <h3 class="sub">Where it lives in the program</h3>
    <pre class="code">${lines.slice(from, to).map((l, i) => { const k = from + i; return `<span class="${hits.includes(k) ? 'hl' : ''}"><i>${k + 1}</i>${esc(l)}</span>`; }).join('\n')}</pre>
    <div class="btns"><button data-act="code">See the whole program</button></div>
    <p class="prov">The program runs on all ${n.toLocaleString()} ${popWord()}; this rule decides part of the outcome wherever its line is reached.</p>`;
}

function inspectCode(): string {
  const c = S.leadSet.B ?? S.compiled.B;
  if (!c) return '';
  return `<p class="hint">One function, <code>evaluate(resident, situation, version)</code>, written by ${esc(short(c.model))}. Both versions live in it, so every difference in outcome traces to a difference in text.</p><pre class="code">${c.code.split('\n').map((l, i) => `<span><i>${i + 1}</i>${esc(l)}</span>`).join('\n')}</pre>`;
}

function inspectDoc(): string {
  const v = S.info!.versions.find((x) => x.id === S.docVer);
  if (!v) return '';
  return `<p class="hint">${v.words.toLocaleString()} words · ${esc(S.info!.provenance)}</p><div class="doc">${esc(v.text)}</div>`;
}

function renderDrawer() {
  const el = $('drawer');
  if (!S.info || !S.tab || S.home) { el.className = ''; el.innerHTML = ''; return; }
  const tab = S.tab;
  const TITLE: Record<Tab, () => string> = {
    me: () => 'What does it do to you?', resident: () => 'Resident', rule: () => 'Rule', code: () => 'The compiled program', doc: () => verLabel(S.docVer),
    law: () => 'The law, as code', impact: () => 'Who it affects', sectors: () => 'Sectors of the economy', income: () => 'Who pays, by income', places: () => (unitName() === 'state' ? 'By state' : 'By district'),
    flow: () => 'Status shifts', spread: () => 'Money per person', voices: () => 'What people say', behaviour: () => 'What they will do', loopholes: () => 'Loopholes', townhall: () => 'Townhall',
    group: () => (S.group ? `${S.group.sector} talk it over` : 'Ask a group'), answers: () => 'Ask everyone', change: () => 'Try a change', trust: () => 'Can you trust it?',
  };
  const BODY: Record<Tab, () => string> = {
    me: viewMe, resident: inspectResident, rule: inspectRule, code: inspectCode, doc: inspectDoc,
    law: viewLaw, impact: viewImpact, sectors: viewSectors, income: viewIncome, places: viewPlaces, flow: viewFlow, spread: viewSpread,
    voices: viewVoices, behaviour: viewBehaviour, loopholes: viewLoopholes, townhall: viewTownhall, group: viewGroup, answers: viewAnswers, change: viewChange, trust: viewTrust,
  };
  const title = TITLE[tab](), body = BODY[tab]();
  const key = `${tab}:${S.selected}:${S.focusRule}:${S.docVer}`;
  const act = document.activeElement as HTMLElement | null;
  // typing in your own profile: refresh the result only, so the field keeps its focus
  if (tab === 'me' && el.dataset.key === key && act && el.contains(act) && /^(INPUT|SELECT)$/.test(act.tagName)) { updateMeResult(); return; }
  const prevScroll = el.dataset.key === key ? el.querySelector('.scroll')?.scrollTop ?? 0 : 0;
  el.className = 'open';
  el.dataset.key = key;
  const back = S.backTab && ['resident', 'rule', 'code', 'doc'].includes(tab) && S.backTab !== tab ? S.backTab : null;
  const focusNote = S.focus && !['resident', 'rule', 'code', 'doc'].includes(tab) ? `<button class="focuschip in" id="clearfocus2">Map: only ${esc(cap1(S.focus.label))} <span>×</span></button>` : '';
  el.innerHTML = `<div class="glass sheet"><div class="hd">${back ? `<button class="iconbtn sm" id="back" title="Back">‹</button>` : ''}<h2>${esc(title)}</h2>${focusNote}${shareSpec() ? `<button class="iconbtn sm sharebtn" id="dshare" title="Share this finding" aria-label="Share">${SHARE_ICON}</button>` : ''}<button id="close" aria-label="Close">×</button></div><div class="scroll body">${body}</div></div>`;
  if (back) $('back').onclick = () => { S.tab = back; S.backTab = null; S.selected = null; S.scene?.setSelected(null); paintScene(); render(); };
  const cf2 = document.getElementById('clearfocus2');
  if (cf2) cf2.onclick = () => setFocus(S.focus!.key, S.focus!.label);
  const sc = el.querySelector('.scroll') as HTMLElement;
  sc.scrollTop = prevScroll;
  if (tab === 'resident' && S.chatScroll) el.querySelector('.askbox')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  S.chatScroll = false;
  wirePanel(el);
  if (tab === 'me') wireMe(el);
  const ds = document.getElementById('dshare');
  if (ds) ds.onclick = () => { const sp = shareSpec(); if (sp) void openShare(sp); };
  el.querySelectorAll<HTMLButtonElement>('[data-ask]').forEach((b) => (b.onclick = () => void askResident(b.dataset.ask!)));
  const f = el.querySelector<HTMLFormElement>('[data-form="ask"]');
  if (f) f.onsubmit = (e) => { e.preventDefault(); const v = (document.getElementById('askq') as HTMLInputElement).value.trim(); if (v) void askResident(v); };
  $('close').onclick = () => { S.tab = null; S.backTab = null; S.selected = null; S.scene?.setSelected(null); S.scene?.resetCamera(900); paintScene(); render(); };
  if (tab === 'code') el.querySelector('.hl')?.scrollIntoView({ block: 'center' });
}

function openRule(id: string, ver: string) {
  if (S.tab && !['resident', 'rule', 'code', 'doc'].includes(S.tab)) S.backTab = S.tab;
  S.focusRule = id; S.ruleVer = S.compiled[ver] ? ver : 'B'; S.tab = 'rule';
  render();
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
  // keep bubbles off every floating panel: measure them rather than guess their size
  const pad = 14;
  const blocks = ['#top.show .tcard', '#top.show .cmdwrap', '#top.show .tright', '#strip.show', '#story.show', '#maptools.show', '#drawer.open .sheet', '#exec.show .exec-card', '#console.show', '#caption.show']
    .flatMap((q) => [...document.querySelectorAll<HTMLElement>(q)])
    .map((e) => e.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0);
  const placed: { x: number; y: number }[] = [];
  for (const b of S.bubbles) {
    const isSay = b.el.classList.contains('say');
    const at = project.call(S.scene, b.lon, b.lat, 3.2);
    const bw = Math.min(b.el.offsetWidth || 200, W), bh = b.el.offsetHeight || 34;
    const box = { l: at.x - bw / 2, r: at.x + bw / 2, t: at.y - bh - 6, b: at.y };
    let ok = at.visible && box.l > 8 && box.r < W - 8 && box.t > 8 && box.b < H - 8;
    if (ok) for (const r of blocks) { if (box.r > r.left - pad && box.l < r.right + pad && box.b > r.top - pad && box.t < r.bottom + pad) { ok = false; break; } }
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
  if (/NEEDS_KEY/.test(msg)) {
    if (!document.getElementById('modal')) setTimeout(() => openKey('That one has no saved answer yet, so it needs a live model call.'), 50);
    return 'Not saved yet: add your own API key to run it live. Anything marked “instant” replays for free.';
  }
  if (/NO_LIVE=1/i.test(msg)) return 'Live model calls are switched off on this server, so only saved answers work here. Questions marked “instant” replay.';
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
  const lines = cleaned ? cleaned.split('\n') : [];
  // Real throughput of what has arrived: a live stream shows the model's own pace, a saved one says so.
  const rate = live && secs > 1 && !S.consoleReplay ? ` · ${Math.round(chars / 4 / secs)} tok/s` : '';
  const metaText = chars
    ? `${S.consoleReplay ? 'saved run · ' : live ? 'live · ' : ''}${S.consoleKind === 'code' ? `${lines.length.toLocaleString()} lines` : `${chars.toLocaleString()} chars`}${rate} · ${secs.toFixed(0)}s`
    : `${live ? 'working… · ' : ''}${secs.toFixed(0)}s`;
  const tail = lines.slice(-9);
  const first = lines.length - tail.length;
  const body = S.consoleKind === 'code'
    ? `<div class="codeview">${tail.map((l, i) => `<div class="cl"><span class="ln">${first + i + 1}</span><span class="lc">${highlightLine(l)}${live && i === tail.length - 1 ? '<i class="caret"></i>' : ''}</span></div>`).join('')}</div>`
    : `<div class="stream"><pre>${esc(cleaned.slice(-1500))}</pre></div>`;
  el.innerHTML = `<div class="hd"><span class="dot ${live ? 'live' : ''}"></span><b>${esc(S.consoleTitle)}</b><span class="meta">${metaText}</span><button type="button" id="console-close" class="cclose" aria-label="Dismiss" title="Dismiss">×</button></div>${chars ? body : ''}`;
  const cb = document.getElementById('console-close');
  if (cb) cb.onclick = () => { clearTimeout(consoleTimer); S.consoleText = ''; renderConsole(); };
}
let consoleTimer = 0;
function consoleStart(title: string, kind: 'code' | 'text' = 'code') { clearTimeout(consoleTimer); S.consoleKind = kind; S.consoleTitle = title; S.consoleText = S.consoleText || ' '; S.consoleT0 = performance.now(); S.consoleT1 = 0; S.consoleReplay = false; renderConsole(); }
function consoleDone(title: string) { S.consoleTitle = title; S.consoleT1 = performance.now(); renderConsole(); clearTimeout(consoleTimer); consoleTimer = window.setTimeout(() => { S.consoleText = ''; renderConsole(); }, 4500); }
setInterval(() => { if (S.consoleText && !S.consoleT1) renderConsole(); }, 500);

// ───────── actions ─────────

function pick(id: string | null) {
  S.selected = id;
  if (id) {
    if (S.tab && !['resident', 'rule', 'code', 'doc'].includes(S.tab)) S.backTab = S.tab;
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
    if (e.type === 'start') { consoleStart(e.saved ? `Loading the program ${short(e.model || model)} wrote from ${n} versions of the law` : `${short(e.model || model)} is reading ${n} versions of the law and writing them as one program`); S.consoleReplay = !!e.saved; }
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
      paintScene(); updateLive();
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
  const a = cv(base, target), b = cv(target, base);
  if (!a || !b) return;
  const host = $('exec');
  S.execRun?.cancel();
  S.revealed = new Uint8Array(S.def!.crowd.length);
  S.consoleText = ''; renderConsole();
  if (S.tab) { S.tab = null; render(); }
  host.className = 'show';
  paintScene();
  let dirty = false;
  const timer = window.setInterval(() => { if (dirty) { dirty = false; paintScene(); updateLive(); } }, 240);
  const sid = S.info!.id;
  let dismissed = false;
  try {
    const run = runExecution({
      host, scenarioId: sid, baseKey: a.key, targetKey: b.key, ctx: S.ctx, code: b.code, modelName: short(b.model),
      codeMeta: `${b.code.split('\n').length} lines · ${short(b.model)} · ${Math.round(b.stats.ms / 1000)} s${b.cached ? ' · saved' : ''}`,
      checks: lawChecks([a, b]),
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
  firstHint();
  if (!dismissed) await sleep(1200); // leave the finished run on screen long enough to read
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
  const timer = window.setInterval(() => { if (dirty) { dirty = false; paintScene(); updateLive(); } }, 220);
  const ck = ctxKey();
  const beforeStatus = cv('A', 'B')!.crowd?.[ck]?.status ?? '';
  const afterStatus = cv('B', 'A')!.crowd?.[ck]?.status ?? '';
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
  if (!dismissed) await sleep(1100);
  if (!S.execRun) { host.className = ''; host.innerHTML = ''; }
}

async function compileBoth(fresh: boolean) {
  if (S.busy.compile) return;
  S.started = true;
  S.busy.compile = true;
  if (fresh) S.compiled = {};
  S.consoleText = '';
  render();
  const sid = S.info!.id;
  const set = await compileSet(S.models.lead, fresh);
  if (S.info!.id !== sid) return;
  S.busy.compile = false;
  if (!set) { consoleDone('Compile failed.'); render(); return; }
  S.compiled = set; S.leadSet = set;
  S.view = 'delta';
  S.cross = null; S.opinion = null;
  render();
  await execute('A', 'B');
  if (S.info!.id !== sid) return;
  render();
  void refreshExamples();
}

/** One button for the whole story: compile the law, run it on everyone, then ask the residents. */
async function runAll() {
  S.started = true;
  if (!(S.compiled.A && S.compiled.B)) {
    await compileBoth(false);
    if (!S.compiled.B) return;
    await sleep(450);
  }
  if (!S.swarm.result) await runSwarm(false);
}

/** Step from the interviewed residents to everyone: the lead writes predict(), it is scored on held-out interviews, then run on the crowd. */
async function runOpinion(fresh = false) {
  if (S.busy.opinion || !S.swarm.result || !S.compiled.A || !S.compiled.B) return;
  S.busy.opinion = true; S.consoleText = ''; render();
  let err = '';
  await postSSE<OpinionEvent>('/api/opinion', { scenarioId: S.info!.id, aKey: cv('A', 'B')!.key, bKey: cv('B', 'A')!.key, ctx: S.ctx, reactions: S.swarm.reactions, fresh }, (e) => {
    if (e.type === 'start') { consoleStart(e.saved ? `Loading the behaviour model ${short(e.model)} wrote from ${e.train} interviews; ${e.test} held back to test it` : `${short(e.model)} is writing a behaviour model from ${e.train} interviews; ${e.test} are held back to test it`); S.consoleReplay = !!e.saved; }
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
  S.busy.studio = true; S.started = true; S.home = false; S.tab = null; S.consoleText = '';
  S.studio = { stage: 'design', fields: [], title: req.title ?? '' };
  render();
  let id = '', err = '';
  await postSSE<StudioEvent>('/api/studio', req, (e) => {
    if (e.type === 'stage') {
      S.studio.stage = e.stage;
      if (e.stage !== 'population') { S.consoleText = ''; consoleStart(e.stage === 'design' ? `${short(e.model ?? S.models.lead)} is reading your document and writing a population generator for it` : `${short(e.model ?? S.models.lead)} is compiling your document into code`); }
      render();
    }
    else if (e.type === 'delta') { S.consoleText += e.text; if (e.replay) S.consoleReplay = true; renderConsole(); }
    else if (e.type === 'population') { S.studio.fields = e.fields; S.consoleText += `\n\n// generator ran ${(e.named + e.crowd).toLocaleString()} times, ${e.generatorErrors} errors\n// each resident now has: ${e.fields.join(', ')}`; renderConsole(); renderStrip(); }
    else if (e.type === 'done') { id = e.scenarioId; S.studio.title = e.title; }
    else if (e.type === 'error') { err = friendlyError(e.error); S.consoleText += `\n${err}`; renderConsole(); }
  });
  if (!id) { S.busy.studio = false; consoleDone(err ? `Could not build a scenario: ${err}` : 'Could not build a scenario from that document.'); render(); return; }
  S.studio.stage = 'run'; renderStrip();
  consoleDone('Scenario built. Loading its residents onto the map.');
  const r = await (await fetch('/api/scenarios')).json();
  S.scenarios = r.scenarios;
  S.busy.studio = false;
  await loadScenario(id);
  await compileBoth(false);
}

async function runGap(model: string) {
  S.gapModel = model; S.tab = 'trust';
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

let lastSwarmBubble = 0;
let swarmOrder: string[] = []; // residents in the order their answers arrived
let swarmSaved = false;
let renderQueued = false;
/** Many small updates a second (answers arriving one by one) redraw at most once a frame. */
function renderSoon() { if (renderQueued) return; renderQueued = true; requestAnimationFrame(() => { renderQueued = false; render(); }); }

async function runSwarm(fresh: boolean) {
  if (S.busy.swarm || !S.compiled.A || !S.compiled.B) return;
  S.busy.swarm = true; S.tab = 'voices'; clearBubbles(); swarmOrder = [];
  S.swarm = { workers: {}, groups: {}, lead: 'wait', leadModel: '', workerModel: '', result: null, reactions: {} };
  S.opinion = null; if (S.view === 'opinion') S.view = 'delta';
  S.consoleText = ''; render();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sc = S.scene as any;
  await postSSE<SwarmEvent>('/api/swarm', { scenarioId: S.info!.id, aKey: cv('A', 'B')!.key, bKey: cv('B', 'A')!.key, ctx: S.ctx, fresh }, (e) => {
    if (e.type === 'plan') { swarmSaved = !!e.cached; S.swarm.leadModel = e.leadModel; S.swarm.workerModel = e.workerModel; for (const g of e.groups) { S.swarm.workers[g.group] = { state: 'wait', n: g.personaIds.length }; S.swarm.groups[g.group] = g.personaIds; } }
    else if (e.type === 'worker_start') { S.swarm.workers[e.group].state = 'run'; sc?.pulseWards?.(wardsOfGroup(e.group), '#0f766e', 2500); }
    else if (e.type === 'reactions' || e.type === 'worker_done') {
      // Answers land as each resident's agent finishes: their beacon takes their stance, and now and then one speaks.
      const fresh = e.reactions.filter((r) => !S.swarm.reactions[r.id]);
      for (const r of e.reactions) S.swarm.reactions[r.id] = r;
      swarmOrder.push(...fresh.map((r) => r.id));
      if (e.type === 'worker_done') { S.swarm.workers[e.group] = { ...S.swarm.workers[e.group], state: 'done', ms: e.ms }; sc?.pulseWards?.(wardsOfGroup(e.group), '#0d9f6e', 1200); }
      const r0 = fresh.find((r) => r.bubble);
      const p0 = r0 && S.info!.personas.find((x) => x.id === r0.id);
      if (p0 && performance.now() - lastSwarmBubble > 650) { lastSwarmBubble = performance.now(); addBubble(p0, r0!.bubble, 3600); }
      if (fresh.length) {
        const st: Record<string, BeaconState> = {};
        for (const p of S.info!.personas) { const r = S.swarm.reactions[p.id]; st[p.id] = r ? { color: r.stance === 'support' ? '#34d399' : r.stance === 'oppose' ? '#ff4d5e' : '#f5b83d', intensity: r.willComply ? 0.6 : 1, pulse: !r.willComply } : { color: '#94a0b4', intensity: 0.12 }; }
        S.scene?.setBeaconStates(st, 260);
      }
      if (e.type === 'reactions') { renderSoon(); return; }
    }
    else if (e.type === 'worker_error') S.swarm.workers[e.group].state = 'err';
    else if (e.type === 'lead_start') { S.swarm.lead = 'run'; S.consoleText = ''; consoleStart(`${short(S.swarm.leadModel || S.models.lead)} (lead) is reading every reaction and hunting for loopholes`, 'text'); S.consoleReplay = swarmSaved; }
    else if (e.type === 'lead_delta') { S.consoleText += e.text; renderConsole(); return; }
    else if (e.type === 'done') { S.swarm.result = e.result; S.swarm.reactions = e.result.reactions; S.swarm.lead = 'done'; if (!S.amendment.trim()) S.amendment = e.result.synthesis.amendmentText; }
    else if (e.type === 'error') { S.consoleText += `\n${friendlyError(e.error)}`; }
    render();
  });
  S.busy.swarm = false;
  consoleDone('Swarm finished.');
  render();
  void refreshExamples();
  if (S.swarm.result) { await sleep(400); await runOpinion(false); }
}

interface StudioSample { slug: string; title: string; place: 'delhi' | 'india'; before: string; after: string; source: string }

/** Text out of a PDF, in the browser: pdf.js loads only when someone drops a PDF. */
async function pdfText(f: File): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= Math.min(doc.numPages, 60); i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    let line = '', out = '';
    for (const it of tc.items as { str?: string; hasEOL?: boolean }[]) { line += it.str ?? ''; if (it.hasEOL) { out += line.trimEnd() + '\n'; line = ''; } else if (it.str && !/\s$/.test(it.str)) line += ' '; }
    pages.push((out + line).replace(/[ \t]+/g, ' ').trim());
  }
  return pages.join('\n\n');
}
const fileText = (f: File) => (/\.pdf$/i.test(f.name) || f.type === 'application/pdf' ? pdfText(f) : f.text());

/** Bring your own document: either another version of the loaded law, or a different law the system has never seen. */
function openDoc(start: 'version' | 'new' = 'new') {
  const ready = !!(S.compiled.A && S.compiled.B);
  let mode: 'version' | 'new' = start === 'version' && ready ? 'version' : 'new';
  let samples: StudioSample[] = [];
  let after = '', before = '', name = '', place: 'delhi' | 'india' = S.info && unitName() === 'state' ? 'india' : 'delhi', note = '';
  document.getElementById('modal')?.remove();
  const m = document.createElement('div');
  m.id = 'modal';
  document.body.appendChild(m);
  const lead = esc(short(S.models.live || S.models.lead));
  const words = (t: string) => t.trim() ? t.trim().split(/\s+/).length : 0;
  const draw = () => {
    m.innerHTML = `<div class="glass mcard"><div class="mhd"><h2>${mode === 'version' ? `Test another version of ${esc(niceTitle(S.info!))}` : 'What would your policy do?'}</h2><button class="x" id="doccancel" aria-label="Close">×</button></div>
      <div class="seg2 mseg"><button data-mode="new" class="${mode === 'new' ? 'on' : ''}">A different law</button><button data-mode="version" class="${mode === 'version' ? 'on' : ''}" ${ready ? '' : 'disabled title="Run the loaded law first"'}>Another version of this law</button></div>
      <label class="drop" id="drop"><input type="file" id="docfile" accept=".pdf,.txt,.md,.text,application/pdf,text/plain" hidden />
        <b>${name ? esc(name) : 'Drop a PDF or text file here'}</b><span>${note || (after ? `${words(after).toLocaleString()} words read · drop another to replace` : 'or click to choose one · notifications, bills, circulars, budget annexures')}</span></label>
      <details class="more" ${after && !name ? 'open' : ''}><summary>${after ? 'Check or edit the text' : 'Or paste the text'}</summary><textarea id="doctext" rows="8" placeholder="Paste the document text here…">${esc(after)}</textarea></details>
      ${mode === 'new' ? `<details class="more"><summary>Optional: the earlier version, to compare against</summary><textarea id="docbefore" rows="6" placeholder="Leave empty if there was no rule before">${esc(before)}</textarea></details>
        <div class="mrow"><span class="mute">Run it on residents of</span><div class="seg2"><button data-place="delhi" class="${place === 'delhi' ? 'on' : ''}">Delhi-NCR</button><button data-place="india" class="${place === 'india' ? 'on' : ''}">India, all states</button></div></div>
        ${samples.length ? `<div class="mrow wrap"><span class="mute">Or try an official document on file:</span>${samples.map((x, k) => `<button class="chip" data-sample="${k}" title="${esc(x.source)}">${esc(x.title)}</button>`).join('')}</div>` : ''}
        <p class="hint">${lead} reads it, decides which facts about a person the law depends on, writes a generator for a population with those facts, compiles the law into code and runs it. Nothing is prepared in advance. ${speed(false, 'about 3 min')}</p>`
      : `<p class="hint">${lead} compiles it into the same program as the two loaded versions and runs it on the same ${S.def!.crowd.length.toLocaleString()} ${popWord()}. ${speed(false, 'about 90 s')}</p>`}
      ${S.noLive ? (STATIC ? '<p class="hint warn">Reading a new document calls a model, so it needs your own API key. <button class="linkb" id="dockey">Add a key</button></p>' : '<p class="hint warn">Live model calls are off on this server, so only documents built here before will replay.</p>') : ''}
      <div class="mrow end"><button id="doccancel2">Cancel</button><button class="primary" id="docgo" ${words(after) < 40 ? 'disabled' : ''}>${mode === 'version' ? 'Compile and run it' : 'Build and run it'}</button></div></div>`;
    const ta = m.querySelector('#doctext') as HTMLTextAreaElement;
    const bf = m.querySelector('#docbefore') as HTMLTextAreaElement | null;
    const go = m.querySelector('#docgo') as HTMLButtonElement;
    ta.oninput = () => { after = ta.value; go.disabled = words(after) < 40; };
    if (bf) bf.oninput = () => { before = bf.value; };
    m.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => (b.onclick = () => { mode = b.dataset.mode as 'version' | 'new'; draw(); }));
    m.querySelectorAll<HTMLButtonElement>('[data-place]').forEach((b) => (b.onclick = () => { place = b.dataset.place as 'delhi' | 'india'; draw(); }));
    m.querySelectorAll<HTMLButtonElement>('[data-sample]').forEach((b) => (b.onclick = () => { const x = samples[Number(b.dataset.sample)]; after = x.after; before = x.before; place = x.place; name = x.title; note = `${words(x.after).toLocaleString()} words · ${x.source}`; draw(); }));
    const load = async (f?: File) => {
      if (!f) return;
      name = f.name; note = 'Reading…'; draw();
      try { after = (await fileText(f)).trim(); note = words(after) < 40 ? 'Hardly any text came out of this file. If it is a scan, paste the text instead.' : ''; }
      catch (e) { after = ''; note = `Could not read it: ${(e as Error).message}`; }
      draw();
    };
    (m.querySelector('#docfile') as HTMLInputElement).onchange = (e) => void load((e.target as HTMLInputElement).files?.[0]);
    const drop = m.querySelector('#drop') as HTMLElement;
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); void load(e.dataTransfer?.files?.[0]); };
    const close = () => m.remove();
    const dk = m.querySelector('#dockey') as HTMLButtonElement | null; if (dk) dk.onclick = () => openKey();
    (m.querySelector('#doccancel') as HTMLButtonElement).onclick = close;
    (m.querySelector('#doccancel2') as HTMLButtonElement).onclick = close;
    m.onclick = (e) => { if (e.target === m) close(); };
    go.onclick = () => {
      const t = after.trim();
      if (words(t) < 40) return;
      close();
      if (mode === 'version') void runPatch(t);
      else void runStudio({ place, before: before.trim() || undefined, after: t, title: name ? name.replace(/\.(pdf|txt|md|text)$/i, '') : undefined });
    };
  };
  draw();
  fetch('/api/studio/samples').then((r) => r.json()).then((r) => { samples = r.samples ?? []; if (m.isConnected) draw(); }).catch(() => {});
}

async function runPatch(doc?: string) {
  if (S.busy.patch || (!doc && !S.amendment.trim())) return;
  S.busy.patch = true; S.consoleText = ''; S.cLabel = doc ? 'Your document' : 'B + amendment'; S.tab = 'change'; render();
  const b = S.info!.versions.find((v) => v.id === 'B')!;
  const text = doc ?? amendedText(b.text, S.amendment);
  const set = await compileSet(S.models.lead, false, [{ id: 'C', text }]);
  S.busy.patch = false;
  if (set?.C) { S.compiled = set; S.view = 'C'; S.tab = 'change'; S.selected = null; render(); await execute('B', 'C'); if (!S.tab) S.tab = 'change'; }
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

/** Open an example from the gallery: load it and run the law once, then let the visitor take it from there. */
async function openExample(id: string) {
  S.home = false;
  if (S.info?.id !== id) await loadScenario(id);
  else render();
  if (!S.compiled.B) await compileBoth(false);
}

/** What can be tried instantly on this scenario and setting, so every suggestion says whether it is saved or live. */
async function refreshExamples() {
  if (!S.info) return;
  const sid = S.info.id;
  const changes = [...(SUGGEST[sid] ?? []), ...(S.swarm.result ? [S.swarm.result.synthesis.amendmentText] : [])];
  try {
    const r = await (await fetch('/api/examples', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenarioId: sid, changes, ctxKey: ctxKey() }) })).json();
    if (S.info?.id !== sid) return;
    S.examples = { changes: r.changes ?? [], polls: r.polls ?? [], asks: r.asks ?? [], groups: r.groups ?? [] };
    renderTop(); renderStrip(); if (S.tab) renderDrawer();
  } catch { /* suggestions just show as live */ }
}

/** Put one question to every named resident at once; one worker per district answers for its people. */
async function runPoll(question: string) {
  if (S.busy.poll || !S.compiled.A || !S.compiled.B) return;
  const sid = S.info!.id;
  S.busy.poll = true; S.pollErr = ''; S.tab = 'answers';
  S.poll = { scenarioId: sid, ctxKey: ctxKey(), question, answers: {}, model: '', ms: 0, running: true };
  S.view = 'poll'; clearBubbles(); paintScene(); render();
  let err = '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sc = S.scene as any;
  await postSSE<PollEvent>('/api/poll', { scenarioId: sid, aKey: cv('A', 'B')!.key, bKey: cv('B', 'A')!.key, ctx: S.ctx, question }, (e) => {
    if (S.info?.id !== sid || !S.poll) return;
    if (e.type === 'plan') { S.poll.model = e.model; S.poll.cached = e.cached; }
    else if (e.type === 'group_start') sc?.pulseWards?.(wardsOfGroup(e.group), '#0f766e', 2200);
    else if (e.type === 'group_done') {
      for (const a of e.answers) S.poll.answers[a.id] = a;
      const a0 = e.answers.find((a) => a.reason); const p0 = a0 && S.info!.personas.find((x) => x.id === a0.id);
      if (p0 && performance.now() - lastSwarmBubble > 700) { lastSwarmBubble = performance.now(); addBubble(p0, a0!.reason.length > 70 ? a0!.reason.slice(0, 68) + '…' : a0!.reason, 3800); }
      paintScene(); renderStrip(); renderMapTools(); if (S.tab === 'answers') renderDrawer();
    }
    else if (e.type === 'group_error') err ||= friendlyError(e.error);
    else if (e.type === 'done') { S.poll = { ...e.result, running: false }; }
    else if (e.type === 'error') err = friendlyError(e.error);
  });
  S.busy.poll = false;
  if (S.poll) S.poll.running = false;
  if (S.poll && !Object.keys(S.poll.answers).length) { S.pollErr = err || 'Nobody answered. Try again in a moment.'; S.poll = null; S.view = 'delta'; }
  else if (err) S.pollErr = `Some groups did not answer: ${err}`;
  paintScene(); render();
  void refreshExamples();
}

/** One resident answers in character, knowing their own legal outcome and what they said in the interviews. */
async function askResident(question: string) {
  const pid = S.selected;
  if (!pid || S.busy.ask || !S.compiled.A || !S.compiled.B) return;
  const p = S.info!.personas.find((x) => x.id === pid);
  if (!p) return;
  const thread = (S.chat[pid] ??= []);
  const history = thread.filter((m) => !m.pending && !m.err && m.a).map((m) => ({ q: m.q, a: m.a }));
  const msg: ChatMsg = { q: question, a: '', pending: true };
  thread.push(msg);
  S.busy.ask = true; S.chatScroll = true; renderDrawer();
  let err = '';
  await postSSE<AskEvent>('/api/ask', { scenarioId: S.info!.id, aKey: cv('A', 'B')!.key, bKey: cv('B', 'A')!.key, ctx: S.ctx, personaId: pid, question, history, reaction: S.swarm.reactions[pid] }, (e) => {
    if (e.type === 'start') { msg.model = e.model; msg.cached = e.cached; }
    else if (e.type === 'delta') { msg.a += e.text; if (S.selected === pid) { const el = document.querySelector('#drawer .ca.pending'); if (el) el.textContent = msg.a; else { S.chatScroll = true; renderDrawer(); } } }
    else if (e.type === 'done') { msg.a = e.answer; msg.model = e.model; msg.cached = e.cached; }
    else if (e.type === 'error') err = friendlyError(e.error);
  });
  msg.pending = false;
  if (!msg.a) { msg.a = err || 'No answer came back.'; msg.err = true; }
  else addBubble(p, msg.a.length > 80 ? msg.a.slice(0, 78) + '…' : msg.a, 6000);
  S.busy.ask = false; S.chatScroll = true;
  if (S.selected === pid) renderDrawer();
  void refreshExamples();
}

/** A handful of residents from one sector talk a question over together, in their own words. */
async function runGroup(sector: string, question: string) {
  if (S.group?.running || !S.compiled.A || !S.compiled.B) return;
  const info = S.info!, sid = info.id;
  const members = info.personas.filter((p) => sectorOf(p) === sector);
  const saved = S.examples.groups.find((g) => g.sector === sector && g.question.trim().toLowerCase() === question.trim().toLowerCase());
  const changed = new Set(changedPeople('A', 'B').map((p) => p.id));
  const score = (p: Persona) => (changed.has(p.id) ? 1 : 0); // not the interviews: the same question picks the same people, so saved answers replay
  const ids = saved?.personaIds ?? [...members].sort((a, b) => score(b) - score(a)).slice(0, 6).map((p) => p.id);
  S.groupSector = sector; S.tab = 'group';
  if (ids.length < 2) { S.group = { sector, question, ids, lines: [], model: '', cached: false, running: false, err: `Only ${ids.length} named ${popWord()} work in ${sector.toLowerCase()}: a group needs two.` }; render(); return; }
  S.group = { sector, question, ids, lines: [], model: '', cached: false, running: true, err: '' };
  S.focus = { key: 'sector', label: sector };
  clearBubbles(); paintScene(); render();
  let err = '';
  await postSSE<GroupEvent>('/api/group', { scenarioId: sid, aKey: cv('A', 'B')!.key, bKey: cv('B', 'A')!.key, ctx: S.ctx, sector, personaIds: ids, question }, (e) => {
    if (S.info?.id !== sid || !S.group) return;
    if (e.type === 'start') { S.group.model = e.model; S.group.cached = e.cached; }
    else if (e.type === 'line') {
      S.group.lines.push(e.line);
      const p = info.personas.find((x) => x.id === e.line.id);
      if (p) { clearBubbles(); S.scene?.setSelected(p.id); addBubble(p, e.line.text.length > 90 ? e.line.text.slice(0, 88) + '…' : e.line.text, 5200, 'say'); }
      if (S.tab === 'group') renderDrawer();
      renderStrip();
    }
    else if (e.type === 'done') { S.group.lines = e.lines; S.group.model = e.model; S.group.cached = e.cached; }
    else if (e.type === 'error') err = friendlyError(e.error);
  });
  if (!S.group) return;
  S.group.running = false;
  if (!S.group.lines.length) S.group.err = err || 'No one answered. Try again in a moment.';
  S.scene?.setSelected(S.selected);
  render();
  void refreshExamples();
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
  S.compiled = {}; S.leadSet = {}; S.baseline = {}; S.cachedCrossModels = []; S.selected = null; S.poll = null; S.chat = {}; S.amendment = ''; S.focus = null; S.group = null; S.groupSector = null; S.story = -1; S.backTab = null; S.hiddenCards.clear(); S.examples = { changes: [], polls: [], asks: [], groups: [] }; S.view = info.smog ? 'B' : 'delta'; S.gapModel = null; S.showGap = false; S.tab = null; S.kernel = [];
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
  {
    const area = geo.wards.map((w) => Math.abs(w.rings.reduce((acc, ring) => { let a = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]); return acc + a / 2; }, 0)) * geo.cosLat);
    const med = [...area].sort((x, y) => x - y)[Math.floor(area.length / 2)] || 1;
    S.wardScale = area.map((a) => Math.max(0.3, Math.min(1, Math.sqrt(med / Math.max(a, 1e-12)) * 1.4)));
  }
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
  S.busy = { ...S.busy, compile: false, swarm: false, gap: false, patch: false, opinion: false, cross: false, poll: false, ask: false };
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
  void refreshExamples();
}

// ───────── captions and title cards, for recorded walkthroughs ─────────

function caption(kicker: string, text?: string) {
  let el = document.getElementById('caption');
  if (!el) { el = document.createElement('div'); el.id = 'caption'; document.body.appendChild(el); }
  if (!kicker && !text) { el.className = ''; return; }
  el.innerHTML = `${kicker ? `<small>${esc(kicker)}</small>` : ''}<div>${esc(text ?? '')}</div>`;
  el.className = 'show';
  placeCaption();
}
/** Centre the caption in the open strip between the top-left and top-right cards. */
function placeCaption() {
  const el = document.getElementById('caption');
  if (!el || !el.classList.contains('show')) return;
  const r = document.querySelector('#drawer.open .sheet')?.getBoundingClientRect();
  const mt = document.querySelector('#maptools.show')?.getBoundingClientRect();
  const left = mt && mt.width ? mt.right + 16 : 16, right = r && r.width ? r.left - 16 : window.innerWidth - 16;
  el.style.left = `${(left + right) / 2}px`;
  el.style.maxWidth = `${Math.max(320, Math.min(640, right - left))}px`;
}
setInterval(placeCaption, 120);

function card(opts: { title: string; sub?: string; foot?: string[] } | null) {
  let el = document.getElementById('card');
  if (!el) { el = document.createElement('div'); el.id = 'card'; document.body.appendChild(el); }
  if (!opts) { el.className = ''; return; }
  el.innerHTML = `<div class="in">${LOGO}<h1>${esc(opts.title)}</h1>${opts.sub ? `<p>${esc(opts.sub)}</p>` : ''}${opts.foot?.length ? `<div class="foot">${opts.foot.map((f) => `<span>${esc(f)}</span>`).join('')}</div>` : ''}</div>`;
  requestAnimationFrame(() => (el!.className = 'show'));
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(window as any).enact = { seedPlan, caption, card, state: S, pick, runAll, openExample, runPoll, askResident, runSwarm, runGroup, storyGo, stopStory, openTab, setFocus, submitCmd, runPatch: (t: string) => { S.amendment = t; return runPatch(); }, execute, executeOpinion, loadScenario, render, paintScene };

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.getElementById('modal') || (e.target as HTMLElement)?.id === 'cmd') return;
  if (S.tab) { S.tab = null; S.backTab = null; S.selected = null; S.scene?.setSelected(null); paintScene(); render(); }
});

const TAB_OK: Partial<Record<Tab, true>> = { me: true, law: true, impact: true, sectors: true, income: true, places: true, flow: true, spread: true, voices: true, behaviour: true, loopholes: true, townhall: true, answers: true, change: true, trust: true };
async function boot() {
  startAnalytics();
  if (STATIC) { localApi = await import('./local/index'); await localApi.installLocalApi(); }
  const r = await (await fetch('/api/scenarios')).json();
  S.scenarios = r.scenarios; S.models = r.models; S.noLive = !!r.noLive;
  registerStudioIdeas();
  fetch('/api/gallery').then((x) => (x.ok ? x.json() : null)).then((g) => { galleryLaws = g?.laws ?? []; if (S.home) renderHome(); }).catch(() => {});
  const q = new URLSearchParams(location.search);
  const want = q.get('s') && S.scenarios.some((x) => x.id === q.get('s')) ? q.get('s')! : S.scenarios[0].id;
  await loadScenario(want);
  if (q.has('s') || q.has('auto')) {
    S.home = false; render();
    if (q.has('auto')) { void runAll(); return; }
    await compileBoth(false);
    if (!S.compiled.B || S.info?.id !== want) return;
    // deep links from a shared finding: a resident, your own profile, or one panel
    const tab = q.get('tab') as Tab | null, pid = q.get('p'), me = q.get('me');
    if (tab && ['voices', 'behaviour', 'loopholes', 'townhall'].includes(tab) && !S.swarm.result) await runSwarm(false);
    if (pid && S.info.personas.some((p) => p.id === pid)) pick(pid);
    else if (me) { meFromParam(me); openTab('me', false); }
    else if (tab && tab in TAB_OK) openTab(tab, false);
  }
}
boot().catch((e) => { document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;inset:auto 12px 12px;z-index:99;color:#ff8b97">${esc(e.stack ?? e)}</pre>`); });
