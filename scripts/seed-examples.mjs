// Saves an answer for everything the page suggests (polls, resident questions, sector group chats, amendments),
// so those suggestions replay instantly for visitors without an API key. Spends API credit once.
// Usage, against the dev server with live calls on:  node scripts/seed-examples.mjs [--port 5175] [scenario ...]
// Or against the static build (npm run preview:static), using a key in the browser and copying what it saved
// into data/:  node scripts/seed-examples.mjs --port 5187 --key-file <file holding the key> [scenario ...]
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const PORT = opt('--port') ?? '5175';
const KEY_FILE = opt('--key-file');
const only = args.filter((a, i) => !a.startsWith('--') && !['--port', '--key-file'].includes(args[i - 1]));
const scenarios = only.length ? only : ['delhi-grap', 'india-budget'];

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  protocolTimeout: 4 * 3600 * 1000,
  args: ['--use-angle=metal', '--enable-unsafe-swiftshader'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
if (KEY_FILE) await page.evaluateOnNewDocument((k) => sessionStorage.setItem('enact.key', k), fs.readFileSync(KEY_FILE, 'utf8').trim());
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

async function seedOne(id) {
  await page.goto(`http://127.0.0.1:${PORT}/?s=${id}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.enact?.state.compiled.B && !window.enact.state.execRun, { timeout: 180000, polling: 300 });
  const plan = await page.evaluate(() => window.enact.seedPlan());
  log(`${id}: ${plan.polls.length} polls, ${plan.asks.length} asks, ${plan.groups.length} groups, ${plan.changes.length} changes`);

  for (const q of plan.polls) {
    const r = await page.evaluate(async (q) => { await window.enact.runPoll(q); const s = window.enact.state; return s.pollErr || `${Object.keys(s.poll?.answers ?? {}).length} answers${s.poll?.cached ? ' (saved)' : ''}`; }, q);
    log(`  poll "${q}": ${r}`);
  }
  for (const a of plan.asks) {
    const r = await page.evaluate(async (a) => {
      const s = window.enact.state;
      s.chat = {}; // each suggestion is a first question: no history
      window.enact.pick(a.personaId);
      await window.enact.askResident(a.question);
      const m = s.chat[a.personaId]?.at(-1);
      return m?.err ? `ERROR ${m.a}` : `${m?.a.length ?? 0} chars${m?.cached ? ' (saved)' : ''}`;
    }, a);
    log(`  ask ${a.personaId} "${a.question}": ${r}`);
  }
  for (const g of plan.groups) {
    const r = await page.evaluate(async (g) => { await window.enact.runGroup(g.sector, g.question); const x = window.enact.state.group; return x?.err ? `ERROR ${x.err}` : `${x?.lines.length ?? 0} lines${x?.cached ? ' (saved)' : ''}`; }, g);
    log(`  group ${g.sector} "${g.question}": ${r}`);
  }
  for (const t of plan.changes) {
    const r = await page.evaluate(async (t) => { await window.enact.runPatch(t); const s = window.enact.state; return s.compiled.C ? `compiled C (${s.compiled.C.rules.length} rules)` : 'ERROR no version C'; }, t);
    log(`  change "${t.slice(0, 60)}…": ${r}`);
  }
}
// A page reload mid-run (a dev server picking up an edit) loses nothing: what was saved replays, so just start that scenario again.
for (const id of scenarios) {
  for (let attempt = 1; ; attempt++) {
    try { await seedOne(id); break; } catch (e) {
      if (attempt >= 4) { log(`${id}: giving up: ${String(e.message).slice(0, 160)}`); break; }
      log(`${id}: ${String(e.message).slice(0, 120)}; starting it again`);
    }
  }
}
if (KEY_FILE) {
  // The static site keeps what a visitor's own runs saved in IndexedDB; copy it into the repository's data folder.
  const saved = await page.evaluate(() => new Promise((res) => {
    const out = {};
    const r = indexedDB.open('enact-local', 1);
    r.onsuccess = () => {
      const c = r.result.transaction('files').objectStore('files').openCursor();
      c.onsuccess = () => { const x = c.result; if (!x) { res(out); return; } out[x.key] = x.value; x.continue(); };
    };
  }));
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
  for (const [p, text] of Object.entries(saved)) {
    if (!p.startsWith('/app/data/')) continue;
    const dest = path.join(root, p.slice('/app/'.length));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
    log(`saved ${path.relative(root, dest)}`);
  }
}
await browser.close();
log('done');
