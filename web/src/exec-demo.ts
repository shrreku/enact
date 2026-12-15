import type { Compiled, CompileEvent } from '../../shared/types';
import { runExecution, type ExecResult } from './exec';

const MODEL = 'claude-fable-5-2';
const MODEL_DISPLAY = 'Opus 5.5';

const SCENARIO_CTX: Record<string, Record<string, string | number>> = {
  'delhi-grap': { stage: 4 },
  'india-budget': {},
};

const host = document.getElementById('exec-host')!;
const statusEl = document.getElementById('status')!;
const runAgainBtn = document.getElementById('run-again') as HTMLButtonElement;
const scnBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-scn]'));

const compiledCache = new Map<string, { A: Compiled; B: Compiled }>();
let currentScenario = new URLSearchParams(location.search).get('scenario') || 'delhi-grap';
if (!(currentScenario in SCENARIO_CTX)) currentScenario = 'delhi-grap';

let activeRun: { done: Promise<ExecResult>; cancel(): void } | null = null;

async function postSSE<T>(url: string, body: unknown, on: (e: T) => void): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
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
      if (chunk.startsWith('data: ')) on(JSON.parse(chunk.slice(6)) as T);
    }
  }
}

async function ensureCompiled(scenarioId: string): Promise<{ A: Compiled; B: Compiled }> {
  const cached = compiledCache.get(scenarioId);
  if (cached) return cached;

  statusEl.textContent = `Loading saved compile (${scenarioId})…`;
  let pair: { A: Compiled; B: Compiled } | null = null;
  await postSSE<CompileEvent>('/api/compile', { scenarioId, model: MODEL }, (ev) => {
    if (ev.type === 'error') throw new Error(ev.error);
    if (ev.type === 'done' && ev.compiled.A && ev.compiled.B) {
      pair = { A: ev.compiled.A, B: ev.compiled.B };
    }
  });
  if (!pair) throw new Error(`No compiled pair returned for ${scenarioId}`);
  compiledCache.set(scenarioId, pair);
  return pair;
}

function syncButtons() {
  for (const b of scnBtns) {
    b.classList.toggle('on', b.dataset.scn === currentScenario);
  }
}

async function start(scenarioId: string) {
  currentScenario = scenarioId;
  syncButtons();

  if (activeRun) {
    activeRun.cancel();
    activeRun = null;
  }

  runAgainBtn.disabled = true;
  try {
    const { A, B } = await ensureCompiled(scenarioId);
    if (currentScenario !== scenarioId) return;

    let batches = 0;
    let pings = 0;
    statusEl.textContent = 'Running…';
    runAgainBtn.disabled = false;

    const run = runExecution({
      host,
      scenarioId,
      baseKey: A.key,
      targetKey: B.key,
      ctx: SCENARIO_CTX[scenarioId] ?? {},
      code: B.code,
      modelName: MODEL_DISPLAY,
      onBatch(_indices, done, n) {
        batches++;
        statusEl.textContent = `batches ${batches} · painted ${done.toLocaleString()}/${n.toLocaleString()} · pings ${pings}`;
      },
      onSample() {
        pings++;
      },
    });
    activeRun = run;

    const result = await run.done;
    if (activeRun === run) {
      activeRun = null;
      statusEl.textContent = `done · ${result.n.toLocaleString()} res · ${result.changed.toLocaleString()} chg · ${result.execMs}ms · ${result.rulesFired}/${result.rulesTotal} rules`;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg !== 'Execution cancelled') {
      statusEl.textContent = `error: ${msg}`;
      console.error(err);
    }
  } finally {
    runAgainBtn.disabled = false;
  }
}

for (const b of scnBtns) {
  b.addEventListener('click', () => {
    const scn = b.dataset.scn!;
    void start(scn);
  });
}

runAgainBtn.addEventListener('click', () => {
  void start(currentScenario);
});

void start(currentScenario);
