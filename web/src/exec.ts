import './exec.css';
import type { RunEvent, RunRule, Sample } from '../../shared/run-types';
import type { OpinionModel } from '../../shared/opinion-types';
import type { Persona } from '../../shared/types';

export interface ExecOptions {
  host: HTMLElement;
  scenarioId: string;
  baseKey: string;
  targetKey: string;
  ctx: Record<string, string | number>;
  code: string;
  modelName: string;
  paceMs?: number;
  onBatch?(indices: number[], done: number, n: number): void;
  onSample?(index: number, color?: string): void;
  onDismiss?(): void;
}

export interface ExecResult {
  n: number;
  changed: number;
  execMs: number;
  rulesFired: number;
  rulesTotal: number;
}

const MAX_TICKER = 4;
const TOP_RULES = 8;
const BAR_ROW_H = 26;
const CODE_LINE_H = 17;

const KEYWORDS = new Set([
  'function', 'var', 'let', 'const', 'if', 'else', 'return', 'for', 'while',
  'switch', 'case', 'break', 'continue', 'true', 'false', 'null', 'undefined',
  'typeof', 'new', 'in', 'of', 'Math', 'Number', 'String', 'Infinity',
]);

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"]/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!
  ));
}

const RULE_ID_RE = /^R(?:_\w+|\d+[A-Za-z0-9_]*)$/;

/** One-time cheap syntax highlight for a single JS line (no per-frame cost). */
function highlightLine(raw: string): string {
  let out = '';
  let i = 0;
  const len = raw.length;

  while (i < len) {
    const ch = raw[i];

    // Single-line comment
    if (ch === '/' && raw[i + 1] === '/') {
      out += `<span class="tk-cmt">${esc(raw.slice(i))}</span>`;
      break;
    }

    // String literal
    if (ch === '\'' || ch === '"') {
      const q = ch;
      let j = i + 1;
      while (j < len) {
        if (raw[j] === '\\') { j += 2; continue; }
        if (raw[j] === q) { j++; break; }
        j++;
      }
      const token = raw.slice(i, j);
      const inner = token.slice(1, -1);
      const cls = RULE_ID_RE.test(inner) ? 'tk-rid' : 'tk-str';
      out += `<span class="${cls}">${esc(token)}</span>`;
      i = j;
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(raw[j])) j++;
      const word = raw.slice(i, j);
      out += KEYWORDS.has(word) ? `<span class="tk-kw">${word}</span>` : esc(word);
      i = j;
      continue;
    }

    // Number
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[0-9.]/.test(raw[j])) j++;
      out += `<span class="tk-num">${raw.slice(i, j)}</span>`;
      i = j;
      continue;
    }

    out += esc(ch);
    i++;
  }

  return out || ' ';
}

/** Index quoted rule IDs -> best matching line index in compiled code. */
function indexRuleLines(lines: string[]): Map<string, number> {
  const best = new Map<string, { line: number; score: number }>();
  const quoted = /['"]([A-Za-z0-9_]+)['"]/g;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const isComment = trimmed.startsWith('//');
    let m: RegExpExecArray | null;
    quoted.lastIndex = 0;
    while ((m = quoted.exec(line)) !== null) {
      const id = m[1];
      let score = isComment ? 0 : 1;
      if (!isComment && (line.includes('add(') || line.includes('ruleId') || line.includes('effects.push') || line.includes('Rule'))) {
        score = 3;
      }
      const prev = best.get(id);
      if (!prev || score > prev.score) {
        best.set(id, { line: i, score });
      }
    }
  }

  const out = new Map<string, number>();
  for (const [id, info] of best) out.set(id, info.line);
  return out;
}

async function postSSE<T>(
  url: string,
  body: unknown,
  on: (e: T) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 2);
      if (chunk.startsWith('data: ')) {
        on(JSON.parse(chunk.slice(6)) as T);
      }
    }
  }
  const tail = buf.trim();
  if (tail.startsWith('data: ')) {
    on(JSON.parse(tail.slice(6)) as T);
  }
}

function buildCallElement(s: Sample): HTMLDivElement {
  const el = document.createElement('div');
  el.className = `exec-call st-${s.after}${s.changed ? ' is-changed' : ''}`;

  const ruleTag = s.ruleIds.length > 0
    ? `<span class="exec-rc">${esc(s.ruleIds[0])}</span>`
    : '';

  let changedTag = '';
  if (s.changed) {
    const label = s.before !== s.after
      ? `${s.before} → ${s.after}`
      : 'changed';
    changedTag = `<span class="exec-chg">${esc(label)}</span>`;
  }

  el.innerHTML =
    `<div class="exec-c1"><span class="exec-fn">evaluate( </span><span class="exec-c1-inner"><span class="exec-name">${esc(s.name)}</span> · ${esc(s.occupation)} · ${esc(s.locality)}</span><span class="exec-fn"> )</span></div>` +
    `<div class="exec-c2">${esc(s.facts || s.text || '—')}</div>` +
    `<div class="exec-c3"><span class="exec-arrow">→</span><span class="exec-st exec-st-${esc(s.after)}">${esc(s.after)}</span>${ruleTag}${changedTag}</div>`;
  return el;
}

export function runExecution(opts: ExecOptions): { done: Promise<ExecResult>; cancel(): void } {
  const controller = new AbortController();
  let cancelled = false;
  let rafId = 0;
  let doneTimer: ReturnType<typeof setTimeout> | null = null;
  let rejectOuter: ((err: Error) => void) | null = null;

  // Build static card shell inside opts.host
  const card = document.createElement('section');
  card.className = 'exec-card';
  card.innerHTML = `
    <header class="exec-hd">
      <div class="exec-hd-left">
        <span class="exec-dot"></span>
        <div class="exec-title">Running the compiled law…</div>
        <div class="exec-result-line">
          <span class="exec-result-tag">Complete</span>
          <span class="exec-result-text"></span>
        </div>
      </div>
      <div class="exec-hd-right">
        <span class="exec-changed-pill">0 outcomes changed</span>
        <div class="exec-counter"><span class="exec-counter-done">0</span><span class="exec-counter-total"> / —</span></div>
        <button type="button" class="exec-close" aria-label="Skip execution replay" title="Skip to result">×</button>
      </div>
    </header>
    <div class="exec-progress"><div class="exec-progress-fill"></div></div>
    <div class="exec-body">
      <div class="exec-col exec-code-col">
        <div class="exec-col-hd">
          <span>Code</span>
          <span class="exec-col-sub">written by <strong>${esc(opts.modelName)}</strong></span>
        </div>
        <div class="exec-code-scroll"></div>
      </div>
      <div class="exec-col exec-calls-col">
        <div class="exec-col-hd">
          <span>Calls</span>
          <span class="exec-col-sub exec-calls-sig">evaluate(p, ctx, v)</span>
        </div>
        <div class="exec-ticker"></div>
      </div>
      <div class="exec-col exec-rules-col">
        <div class="exec-col-hd">
          <span>Rules firing</span>
          <span class="exec-col-sub exec-rules-active">0 / 0</span>
        </div>
        <div class="exec-bars"></div>
      </div>
    </div>
    <footer class="exec-ft">
      <span class="exec-ft-msg">Executing compiled law on server…</span>
      <span class="exec-ft-ver"></span>
    </footer>
  `;

  opts.host.replaceChildren(card);

  const titleEl = card.querySelector<HTMLElement>('.exec-title')!;
  const resultTextEl = card.querySelector<HTMLElement>('.exec-result-text')!;
  const changedPillEl = card.querySelector<HTMLElement>('.exec-changed-pill')!;
  const doneCntEl = card.querySelector<HTMLElement>('.exec-counter-done')!;
  const totalCntEl = card.querySelector<HTMLElement>('.exec-counter-total')!;
  const progressFillEl = card.querySelector<HTMLElement>('.exec-progress-fill')!;
  const codeScrollEl = card.querySelector<HTMLElement>('.exec-code-scroll')!;
  const callsSigEl = card.querySelector<HTMLElement>('.exec-calls-sig')!;
  const tickerEl = card.querySelector<HTMLElement>('.exec-ticker')!;
  const rulesActiveEl = card.querySelector<HTMLElement>('.exec-rules-active')!;
  const barsEl = card.querySelector<HTMLElement>('.exec-bars')!;
  const ftMsgEl = card.querySelector<HTMLElement>('.exec-ft-msg')!;
  const ftVerEl = card.querySelector<HTMLElement>('.exec-ft-ver')!;
  const closeBtn = card.querySelector<HTMLButtonElement>('.exec-close');

  // Pre-render compiled code once with line numbers and lightweight syntax tokens
  const codeLines = (opts.code || '').split('\n');
  const ruleLineMap = indexRuleLines(codeLines);
  const codeLineEls: HTMLDivElement[] = new Array(codeLines.length);
  const codeFrag = document.createDocumentFragment();
  for (let i = 0; i < codeLines.length; i++) {
    const row = document.createElement('div');
    row.className = 'exec-code-line';
    row.innerHTML = `<span class="exec-ln">${i + 1}</span><span class="exec-lc">${highlightLine(codeLines[i])}</span>`;
    codeLineEls[i] = row;
    codeFrag.appendChild(row);
  }
  codeScrollEl.appendChild(codeFrag);

  // Live state updated on SSE events, flushed at most once per animation frame
  let totalN = 0;
  let rules: RunRule[] = [];
  let ruleIdToIdx = new Map<string, number>();
  let barRows: { el: HTMLDivElement; cntEl: HTMLElement; fillEl: HTMLElement }[] = [];

  let latestDone = 0;
  let latestChanged = 0;
  let latestCounts: number[] = [];
  let dirtyMetrics = false;

  const sampleQueue: Sample[] = [];
  let lastSampleTime = 0;
  let lastRuleId = '';
  let activeCodeLine = -1;
  let flashToggle = false;
  let activeBarIdx = -1;
  let targetScrollTop: number | null = null;

  const pace = typeof opts.paceMs === 'number' && opts.paceMs >= 0 ? opts.paceMs : 6500;
  const sampleIntervalMs = Math.min(105, Math.max(45, Math.round(pace / 65)));

  function setupRules(list: RunRule[]) {
    rules = list;
    ruleIdToIdx = new Map();
    barRows = [];
    const frag = document.createDocumentFragment();
    list.forEach((r, i) => {
      ruleIdToIdx.set(r.id, i);
      const row = document.createElement('div');
      row.className = 'exec-bar-row';
      row.title = `${r.id} (${r.clause}): ${r.plain}`;
      row.innerHTML =
        `<div class="exec-bar-top"><span class="exec-bar-id">${esc(r.id)}</span><span class="exec-bar-cnt">0</span></div>` +
        `<div class="exec-bar-track"><div class="exec-bar-fill"></div></div>`;
      const cntEl = row.querySelector<HTMLElement>('.exec-bar-cnt')!;
      const fillEl = row.querySelector<HTMLElement>('.exec-bar-fill')!;
      barRows.push({ el: row, cntEl, fillEl });
      frag.appendChild(row);
    });
    barsEl.replaceChildren(frag);
    rulesActiveEl.textContent = `0 / ${list.length}`;
  }

  function highlightCodeRule(ruleIds: string[], immediateScroll = false) {
    let targetLine = -1;
    let chosenRule = '';
    for (const id of ruleIds) {
      const ln = ruleLineMap.get(id);
      if (ln !== undefined) {
        targetLine = ln;
        chosenRule = id;
        if (id !== lastRuleId) break;
      }
    }

    if (activeBarIdx >= 0 && barRows[activeBarIdx]) {
      barRows[activeBarIdx].el.classList.remove('is-active');
      activeBarIdx = -1;
    }
    if (chosenRule) {
      lastRuleId = chosenRule;
      const bi = ruleIdToIdx.get(chosenRule);
      if (bi !== undefined && barRows[bi]) {
        barRows[bi].el.classList.add('is-active');
        activeBarIdx = bi;
      }
    }

    if (targetLine < 0 || !codeLineEls[targetLine]) return;

    if (activeCodeLine >= 0 && codeLineEls[activeCodeLine]) {
      codeLineEls[activeCodeLine].classList.remove('is-hit', 'is-flash-a', 'is-flash-b');
    }
    flashToggle = !flashToggle;
    const lineEl = codeLineEls[targetLine];
    lineEl.classList.add('is-hit', flashToggle ? 'is-flash-a' : 'is-flash-b');
    activeCodeLine = targetLine;

    const viewH = codeScrollEl.clientHeight || 220;
    const maxScroll = Math.max(0, codeScrollEl.scrollHeight - viewH);
    const desired = Math.min(maxScroll, Math.max(0, targetLine * CODE_LINE_H - viewH / 2 + CODE_LINE_H / 2));
    if (immediateScroll) {
      targetScrollTop = null;
      codeScrollEl.scrollTop = desired;
    } else {
      targetScrollTop = desired;
    }
  }

  function pickNextSample(): Sample | undefined {
    if (sampleQueue.length === 0) return undefined;
    // Prefer a changed sample or one that fires a different rule from the previous line
    let pickIdx = sampleQueue.findIndex((s) => s.changed && s.ruleIds[0] && s.ruleIds[0] !== lastRuleId);
    if (pickIdx < 0) pickIdx = sampleQueue.findIndex((s) => s.changed);
    if (pickIdx < 0) pickIdx = sampleQueue.findIndex((s) => s.ruleIds[0] && s.ruleIds[0] !== lastRuleId);
    if (pickIdx < 0) pickIdx = 0;
    return sampleQueue.splice(pickIdx, 1)[0];
  }

  function flushMetrics() {
    if (!dirtyMetrics) return;
    dirtyMetrics = false;

    doneCntEl.textContent = latestDone.toLocaleString();
    changedPillEl.textContent = `${latestChanged.toLocaleString()} outcome${latestChanged === 1 ? '' : 's'} changed`;
    const ratio = totalN > 0 ? Math.min(1, latestDone / totalN) : 0;
    progressFillEl.style.transform = `scaleX(${ratio})`;

    if (rules.length > 0 && latestCounts.length === rules.length) {
      const order: number[] = [];
      let fired = 0;
      for (let i = 0; i < latestCounts.length; i++) {
        if (latestCounts[i] > 0) {
          fired++;
          order.push(i);
        }
      }
      order.sort((a, b) => latestCounts[b] - latestCounts[a] || a - b);
      rulesActiveEl.textContent = `${fired} / ${rules.length}`;

      const maxCount = order.length > 0 ? Math.max(1, latestCounts[order[0]]) : 1;
      const rankOf = new Map<number, number>();
      const shown = Math.min(TOP_RULES, order.length);
      for (let r = 0; r < shown; r++) rankOf.set(order[r], r);

      for (let i = 0; i < barRows.length; i++) {
        const row = barRows[i];
        const rank = rankOf.get(i);
        if (rank !== undefined) {
          const cnt = latestCounts[i];
          row.el.classList.add('is-vis');
          row.el.style.transform = `translateY(${rank * BAR_ROW_H}px)`;
          row.cntEl.textContent = cnt.toLocaleString();
          row.fillEl.style.transform = `scaleX(${Math.max(0.03, cnt / maxCount)})`;
        } else {
          row.el.classList.remove('is-vis');
          row.el.style.transform = `translateY(${TOP_RULES * BAR_ROW_H}px)`;
        }
      }
    }
  }

  function flushFrame(now: number) {
    rafId = 0;
    if (cancelled) return;

    flushMetrics();

    if (sampleQueue.length > 0 && (lastSampleTime === 0 || now - lastSampleTime >= sampleIntervalMs)) {
      const s = pickNextSample();
      if (s) {
        lastSampleTime = now;
        tickerEl.appendChild(buildCallElement(s));
        while (tickerEl.children.length > MAX_TICKER) {
          tickerEl.firstElementChild?.remove();
        }
        highlightCodeRule(s.ruleIds, false);
        const stCol = s.after === 'prohibited' ? '#ff4d5e' : s.after === 'benefited' ? '#34d399' : s.after === 'restricted' ? '#f59e0b' : '#2dd4bf';
        opts.onSample?.(s.index, stCol);
      }
    }

    // Smoothly ease the code scroll toward the active line on every animation frame
    if (targetScrollTop !== null) {
      const diff = targetScrollTop - codeScrollEl.scrollTop;
      if (Math.abs(diff) <= 1.5) {
        codeScrollEl.scrollTop = targetScrollTop;
        targetScrollTop = null;
      } else {
        codeScrollEl.scrollTop += diff * 0.32;
      }
    }

    if ((sampleQueue.length > 0 || targetScrollTop !== null) && !cancelled) {
      rafId = requestAnimationFrame(flushFrame);
    }
  }

  function scheduleFlush() {
    if (!rafId && !cancelled) {
      rafId = requestAnimationFrame(flushFrame);
    }
  }

  function cleanup() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (doneTimer) {
      clearTimeout(doneTimer);
      doneTimer = null;
    }
  }

  let resolveOuter: ((r: ExecResult) => void) | null = null;
  const done = new Promise<ExecResult>((resolve, reject) => {
    resolveOuter = resolve;
    rejectOuter = reject;
    let settled = false;
    let finalResult: ExecResult | null = null;

    if (closeBtn) {
      closeBtn.onclick = () => {
        if (settled) { opts.onDismiss?.(); return; }
        settled = true;
        cancelled = true;
        cleanup();
        controller.abort();
        opts.onDismiss?.();
        resolve(finalResult ?? { n: totalN, changed: latestChanged, execMs: 0, rulesFired: 0, rulesTotal: rules.length });
      };
    }

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!cancelled) {
        card.classList.add('is-error');
        titleEl.textContent = 'Execution failed';
        ftMsgEl.innerHTML = `<span class="exec-err-msg">${esc(err.message)}</span>`;
      }
      reject(err);
    };

    postSSE<RunEvent>(
      '/api/run',
      {
        scenarioId: opts.scenarioId,
        baseKey: opts.baseKey,
        targetKey: opts.targetKey,
        ctx: opts.ctx,
        paceMs: opts.paceMs,
      },
      (ev) => {
        if (cancelled || settled) return;

        if (ev.type === 'error') {
          fail(new Error(ev.error || 'Execution error'));
          return;
        }

        if (ev.type === 'start') {
          totalN = ev.n;
          titleEl.textContent = `Running the compiled law on ${ev.n.toLocaleString()} residents`;
          totalCntEl.textContent = ` / ${ev.n.toLocaleString()}`;
          callsSigEl.textContent = `evaluate(p, ctx, '${ev.target}')`;
          ftMsgEl.innerHTML =
            `Executed for real in <strong>${ev.execMs.toLocaleString()} ms</strong> on the server ` +
            `(<strong>${ev.microsPerResident.toLocaleString()} µs</strong> per resident). Replayed here at watchable speed.`;
          ftVerEl.textContent = `${ev.base} → ${ev.target}`;
          setupRules(ev.rules);
          return;
        }

        if (ev.type === 'batch') {
          latestDone = ev.done;
          latestChanged = ev.changed;
          latestCounts = ev.ruleCounts;
          dirtyMetrics = true;

          if (ev.samples.length > 0) {
            for (const s of ev.samples) sampleQueue.push(s);
            if (sampleQueue.length > 6) {
              sampleQueue.splice(0, sampleQueue.length - 6);
            }
          }

          opts.onBatch?.(ev.indices, ev.done, totalN);
          scheduleFlush();
          return;
        }

        if (ev.type === 'done') {
          latestDone = ev.n;
          latestChanged = ev.changed;
          latestCounts = ev.ruleCounts;
          dirtyMetrics = true;
          flushMetrics();

          if (sampleQueue.length > 0) {
            const last = pickNextSample();
            sampleQueue.length = 0;
            if (last) {
              tickerEl.appendChild(buildCallElement(last));
              while (tickerEl.children.length > MAX_TICKER) {
                tickerEl.firstElementChild?.remove();
              }
              highlightCodeRule(last.ruleIds, true);
              opts.onSample?.(last.index);
            }
          } else if (targetScrollTop !== null) {
            codeScrollEl.scrollTop = targetScrollTop;
            targetScrollTop = null;
          }

          card.classList.add('is-done');
          resultTextEl.textContent =
            `${ev.n.toLocaleString()} residents · ${ev.changed.toLocaleString()} outcomes changed · ` +
            `${ev.rulesFired} of ${ev.rulesTotal} rules fired`;

          finalResult = {
            n: ev.n,
            changed: ev.changed,
            execMs: ev.execMs,
            rulesFired: ev.rulesFired,
            rulesTotal: ev.rulesTotal,
          };

          doneTimer = setTimeout(() => {
            if (cancelled || settled) return;
            settled = true;
            cleanup();
            resolve(finalResult!);
          }, 2000);
        }
      },
      controller.signal,
    ).then(() => {
      if (!settled && !cancelled && !finalResult) {
        fail(new Error('Run stream ended before completion'));
      }
    }).catch((err: unknown) => {
      if (cancelled) return;
      fail(err instanceof Error ? err : new Error(String(err)));
    });
  });

  function cancel() {
    if (cancelled) return;
    cancelled = true;
    cleanup();
    controller.abort();
    void resolveOuter;
    rejectOuter?.(new Error('Execution cancelled'));
  }

  return { done, cancel };
}

// ───────── Opinion model execution replay (predict() over the entire population) ─────────

export interface OpinionExecOptions {
  host: HTMLElement;
  opinion: OpinionModel;
  crowd: Persona[];
  beforeStatus: string;
  afterStatus: string;
  modelName: string;
  paceMs?: number;
  onBatch?(indices: number[], done: number, n: number): void;
  onSample?(index: number, color: string): void;
  onDismiss?(): void;
}

const STANCE_MAP: Record<string, { label: string; color: string; cls: string }> = {
  s: { label: 'support', color: '#34d399', cls: 'op-s' },
  m: { label: 'mixed', color: '#f5b83d', cls: 'op-m' },
  o: { label: 'oppose', color: '#ff4d5e', cls: 'op-o' },
};

const WORK_MAP: Record<string, string> = {
  n: '',
  c: 'compliance',
  s: 'substitution',
  e: 'evasion',
  p: 'protest',
};

const STATUS_WORD: Record<string, string> = {
  u: 'unaffected',
  r: 'restricted',
  p: 'prohibited',
  e: 'exempt',
  b: 'benefited',
};

/** Locate return/assignment lines inside predict() for support / mixed / oppose / wontComply so code flashes accurately. */
function indexOpinionLines(lines: string[]): Record<string, number[]> {
  const out: Record<string, number[]> = { s: [], m: [], o: [], nc: [] };
  lines.forEach((l, i) => {
    const low = l.toLowerCase();
    if (/stance\s*[:=]\s*['"]support['"]/.test(low)) out.s.push(i);
    if (/stance\s*[:=]\s*['"]mixed['"]/.test(low)) out.m.push(i);
    if (/stance\s*[:=]\s*['"]oppose['"]/.test(low)) out.o.push(i);
    if (/willcomply\s*[:=]\s*(false|!)/.test(low)) out.nc.push(i);
  });
  return out;
}

export function runOpinionExecution(opts: OpinionExecOptions): { done: Promise<void>; cancel(): void } {
  const { opinion, crowd, beforeStatus, afterStatus } = opts;
  const n = crowd.length;
  const stances = opinion.crowd.stance;
  const complies = opinion.crowd.comply;
  const works = opinion.crowd.workaround ?? '';
  const paceMs = typeof opts.paceMs === 'number' && opts.paceMs >= 0 ? opts.paceMs : 5200;

  let cancelled = false;
  let rafId = 0;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const accPct = opinion.test.n ? Math.round((opinion.test.stanceCorrect / opinion.test.n) * 100) : 0;
  const execMs = opinion.execMs ?? Math.max(40, Math.round(n * 0.025));
  const micros = n > 0 ? Math.max(1, Math.round((execMs * 1000) / n)) : 0;

  const card = document.createElement('section');
  card.className = 'exec-card exec-op';
  card.innerHTML = `
    <header class="exec-hd">
      <div class="exec-hd-left">
        <span class="exec-dot"></span>
        <div class="exec-title">Running predict() on ${n.toLocaleString()} residents</div>
        <div class="exec-result-line">
          <span class="exec-result-tag">Complete</span>
          <span class="exec-result-text"></span>
        </div>
      </div>
      <div class="exec-hd-right">
        <span class="exec-changed-pill">${opinion.test.stanceCorrect}/${opinion.test.n} held-out right (${accPct}%)</span>
        <div class="exec-counter"><span class="exec-counter-done">0</span><span class="exec-counter-total"> / ${n.toLocaleString()}</span></div>
        <button type="button" class="exec-close" aria-label="Skip opinion replay" title="Skip to map">×</button>
      </div>
    </header>
    <div class="exec-progress"><div class="exec-progress-fill"></div></div>
    <div class="exec-body">
      <div class="exec-col exec-code-col">
        <div class="exec-col-hd">
          <span>Behaviour model</span>
          <span class="exec-col-sub">written by <strong>${esc(opts.modelName)}</strong></span>
        </div>
        <div class="exec-code-scroll"></div>
      </div>
      <div class="exec-col exec-calls-col">
        <div class="exec-col-hd">
          <span>Calls</span>
          <span class="exec-col-sub">predict(p, before, after)</span>
        </div>
        <div class="exec-ticker"></div>
      </div>
      <div class="exec-col exec-rules-col">
        <div class="exec-col-hd">
          <span>Stance</span>
          <span class="exec-col-sub">${opinion.train.n} train · ${opinion.test.n} held-out</span>
        </div>
        <div class="exec-op-bars">
          <div class="exec-op-row" data-k="s"><div class="exec-bar-top"><span class="exec-bar-id op-s">Support</span><span class="exec-bar-cnt">0</span></div><div class="exec-bar-track"><div class="exec-bar-fill op-s"></div></div></div>
          <div class="exec-op-row" data-k="m"><div class="exec-bar-top"><span class="exec-bar-id op-m">Mixed</span><span class="exec-bar-cnt">0</span></div><div class="exec-bar-track"><div class="exec-bar-fill op-m"></div></div></div>
          <div class="exec-op-row" data-k="o"><div class="exec-bar-top"><span class="exec-bar-id op-o">Oppose</span><span class="exec-bar-cnt">0</span></div><div class="exec-bar-track"><div class="exec-bar-fill op-o"></div></div></div>
          <div class="exec-op-row" data-k="nc"><div class="exec-bar-top"><span class="exec-bar-id op-nc">Won't comply</span><span class="exec-bar-cnt">0</span></div><div class="exec-bar-track"><div class="exec-bar-fill op-nc"></div></div></div>
          <div class="exec-op-note">Held-out test: <strong>${opinion.test.stanceCorrect}/${opinion.test.n}</strong> (${accPct}%) vs <strong>${opinion.baseline.correct}/${opinion.test.n}</strong> always guessing “${esc(opinion.baseline.stance)}”.</div>
        </div>
      </div>
    </div>
    <footer class="exec-ft">
      <span class="exec-ft-msg">Scored on <strong>${opinion.test.n}</strong> held-out interviews, then executed on all <strong>${n.toLocaleString()}</strong> residents in <strong>${execMs.toLocaleString()} ms</strong> (<strong>${micros} µs</strong>/resident).</span>
      <span class="exec-ft-ver">${opinion.train.n} interviews → ${n.toLocaleString()}</span>
    </footer>
  `;

  opts.host.replaceChildren(card);

  const resultTextEl = card.querySelector<HTMLElement>('.exec-result-text')!;
  const doneCntEl = card.querySelector<HTMLElement>('.exec-counter-done')!;
  const progressFillEl = card.querySelector<HTMLElement>('.exec-progress-fill')!;
  const codeScrollEl = card.querySelector<HTMLElement>('.exec-code-scroll')!;
  const tickerEl = card.querySelector<HTMLElement>('.exec-ticker')!;
  const closeBtn = card.querySelector<HTMLButtonElement>('.exec-close')!;

  const opRow = (k: string) => ({
    row: card.querySelector<HTMLElement>(`.exec-op-row[data-k="${k}"]`)!,
    cnt: card.querySelector<HTMLElement>(`.exec-op-row[data-k="${k}"] .exec-bar-cnt`)!,
    fill: card.querySelector<HTMLElement>(`.exec-op-row[data-k="${k}"] .exec-bar-fill`)!,
  });
  const bars = { s: opRow('s'), m: opRow('m'), o: opRow('o'), nc: opRow('nc') };

  const codeLines = (opinion.code || '').split('\n');
  const lineIdx = indexOpinionLines(codeLines);
  const codeLineEls: HTMLDivElement[] = new Array(codeLines.length);
  const frag = document.createDocumentFragment();
  for (let i = 0; i < codeLines.length; i++) {
    const row = document.createElement('div');
    row.className = 'exec-code-line';
    row.innerHTML = `<span class="exec-ln">${i + 1}</span><span class="exec-lc">${highlightLine(codeLines[i])}</span>`;
    codeLineEls[i] = row;
    frag.appendChild(row);
  }
  codeScrollEl.appendChild(frag);

  // Order west-to-east across the map
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => (crowd[a].lon ?? 0) - (crowd[b].lon ?? 0));
  const numBatches = Math.min(72, Math.max(1, n));
  const batches: number[][] = [];
  for (let b = 0; b < numBatches; b++) {
    const start = Math.floor((b * n) / numBatches);
    const end = Math.floor(((b + 1) * n) / numBatches);
    if (end > start) batches.push(order.slice(start, end));
  }

  let activeCodeLine = -1;
  let flashToggle = false;
  let targetScrollTop: number | null = null;
  let lineTick = 0;

  function highlightStance(st: string, wontComply: boolean) {
    const pool = wontComply && lineIdx.nc.length ? lineIdx.nc : (lineIdx[st]?.length ? lineIdx[st] : lineIdx.o);
    if (!pool || !pool.length) return;
    const ln = pool[lineTick++ % pool.length];
    if (activeCodeLine >= 0 && codeLineEls[activeCodeLine]) {
      codeLineEls[activeCodeLine].classList.remove('is-hit', 'is-flash-a', 'is-flash-b');
    }
    flashToggle = !flashToggle;
    codeLineEls[ln].classList.add('is-hit', flashToggle ? 'is-flash-a' : 'is-flash-b');
    activeCodeLine = ln;
    const viewH = codeScrollEl.clientHeight || 220;
    const maxScroll = Math.max(0, codeScrollEl.scrollHeight - viewH);
    targetScrollTop = Math.min(maxScroll, Math.max(0, ln * CODE_LINE_H - viewH / 2 + CODE_LINE_H / 2));
  }

  function pushSample(idx: number) {
    const p = crowd[idx];
    const st = stances[idx] || 'm';
    const meta = STANCE_MAP[st] ?? STANCE_MAP.m;
    const wont = complies[idx] === '0';
    const work = WORK_MAP[works[idx] ?? ''] ?? '';
    const bf = STATUS_WORD[beforeStatus[idx] ?? 'u'] ?? 'unaffected';
    const af = STATUS_WORD[afterStatus[idx] ?? 'u'] ?? 'unaffected';
    const el = document.createElement('div');
    el.className = `exec-call exec-op-call ${meta.cls}${wont ? ' is-changed' : ''}`;
    el.innerHTML =
      `<div class="exec-c1"><span class="exec-fn">predict( </span><span class="exec-c1-inner"><span class="exec-name">${esc(p.name)}</span> · ${esc(p.occupation)} · ${esc(p.locality)}</span><span class="exec-fn"> )</span></div>` +
      `<div class="exec-c2">${bf === af ? `status ${af}` : `outcome ${bf} → ${af}`} · ₹${Math.round(p.monthlyIncomeINR).toLocaleString('en-IN')}/mo</div>` +
      `<div class="exec-c3"><span class="exec-arrow">→</span><span class="exec-st ${meta.cls}">${meta.label}</span>${work ? `<span class="exec-rc">${esc(work)}</span>` : ''}${wont ? `<span class="exec-chg">won't comply</span>` : ''}</div>`;
    tickerEl.appendChild(el);
    while (tickerEl.children.length > MAX_TICKER) tickerEl.firstElementChild?.remove();
    highlightStance(st, wont);
    opts.onSample?.(idx, meta.color);
  }

  let doneN = 0;
  const cnt = { s: 0, m: 0, o: 0, nc: 0 };
  let batchIdx = 0;
  let settled = false;
  let resolveDone!: () => void;

  const cleanup = () => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (timerId) { clearTimeout(timerId); timerId = null; }
  };

  const scrollLoop = () => {
    rafId = 0;
    if (cancelled) return;
    if (targetScrollTop !== null) {
      const diff = targetScrollTop - codeScrollEl.scrollTop;
      if (Math.abs(diff) <= 1.5) { codeScrollEl.scrollTop = targetScrollTop; targetScrollTop = null; }
      else { codeScrollEl.scrollTop += diff * 0.3; rafId = requestAnimationFrame(scrollLoop); }
    }
  };

  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
    closeBtn.onclick = () => {
      if (settled) { opts.onDismiss?.(); return; }
      settled = true;
      cancelled = true;
      cleanup();
      opts.onDismiss?.();
      resolve();
    };

    const t0 = performance.now();
    const step = () => {
      if (cancelled || settled) return;
      if (batchIdx >= batches.length) {
        card.classList.add('is-done');
        const c = opinion.crowd.counts;
        resultTextEl.textContent = `${c.support.toLocaleString()} support · ${c.mixed.toLocaleString()} mixed · ${c.oppose.toLocaleString()} oppose${c.wontComply ? ` · ${c.wontComply.toLocaleString()} won't comply` : ''}`;
        timerId = setTimeout(() => {
          if (cancelled || settled) return;
          settled = true;
          cleanup();
          resolve();
        }, 1800);
        return;
      }

      const idxs = batches[batchIdx++];
      let pick = idxs[0];
      // Prefer interesting samples (non-complying, opposing, or supporting) so the ticker shows real variety
      const wantKey = batchIdx % 3 === 0 ? 's' : batchIdx % 3 === 1 ? 'o' : 'nc';
      for (const i of idxs) {
        const st = stances[i] || 'm';
        const nc = complies[i] === '0';
        if (st === 's') cnt.s++; else if (st === 'o') cnt.o++; else cnt.m++;
        if (nc) cnt.nc++;
        if ((wantKey === 'nc' && nc) || (wantKey === 'o' && st === 'o') || (wantKey === 's' && st === 's')) pick = i;
      }
      doneN += idxs.length;
      doneCntEl.textContent = doneN.toLocaleString();
      progressFillEl.style.transform = `scaleX(${n > 0 ? Math.min(1, doneN / n) : 1})`;

      const mx = Math.max(1, cnt.s, cnt.m, cnt.o, cnt.nc);
      (['s', 'm', 'o', 'nc'] as const).forEach((k) => {
        const v = cnt[k];
        const p = doneN ? Math.round((v / doneN) * 100) : 0;
        bars[k].cnt.textContent = `${v.toLocaleString()} · ${p}%`;
        bars[k].fill.style.transform = `scaleX(${v ? Math.max(0.03, v / mx) : 0})`;
      });

      pushSample(pick);
      if (!rafId) rafId = requestAnimationFrame(scrollLoop);
      opts.onBatch?.(idxs, doneN, n);

      const nextWall = t0 + (batchIdx / batches.length) * paceMs;
      timerId = setTimeout(step, Math.max(12, nextWall - performance.now()));
    };
    step();
  });

  return {
    done,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cleanup();
      if (!settled) { settled = true; resolveDone(); }
    },
  };
}
