// Records the 1080p launch video for X:
// title card → 11-law gallery + compare + loophole wall → Delhi GRAP compile/run (honest checks) → sectors & income →
// gradual resident interviews + 96% behaviour model + loopholes + clause provenance → model gap →
// India Budget "What does it do to me?" + live edit + Share card + Version C amendment → GST 2.0 + upload → end card.
// Usage: node scripts/record-x.mjs [out.mp4] [--port 5187]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const portAt = args.indexOf('--port');
const PORT = portAt >= 0 ? args[portAt + 1] : '5187';
const OUT = path.resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--port') ?? 'demo/enact-x-v4.mp4');
const OUT_LIGHT = OUT.replace(/\.mp4$/i, '-light.mp4');
const W = 1920, H = 1080;
const FRAMES = fs.mkdtempSync(path.join(os.tmpdir(), 'enact-x-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(path.dirname(OUT), { recursive: true });

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--use-angle=metal', '--enable-unsafe-swiftshader', `--window-size=${W},${H}`, '--hide-scrollbars'],
  defaultViewport: { width: W, height: H, deviceScaleFactor: 1 },
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
const cdp = await page.createCDPSession();

// ── capture: screencast frames with their timestamps; paused stretches are cut out ──
const frames = [];
let recording = false, pausedAt = 0, pausedTotal = 0, n = 0;
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  try { await cdp.send('Page.screencastFrameAck', { sessionId }); } catch { /* closing */ }
  if (!recording) return;
  const file = path.join(FRAMES, `f${String(++n).padStart(6, '0')}.jpg`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  frames.push({ file, ts: (metadata?.timestamp ?? Date.now() / 1000) - pausedTotal });
});
const pause = () => { if (recording) { recording = false; pausedAt = Date.now() / 1000; } };
const resume = () => { if (!recording) { if (pausedAt) pausedTotal += Date.now() / 1000 - pausedAt; pausedAt = 0; recording = true; } };

// ── on-screen cursor ──
async function installCursor() {
  await page.evaluate(() => {
    const st = document.createElement('style');
    st.textContent = `#xcur{position:fixed;left:-40px;top:-40px;z-index:99;width:22px;height:22px;pointer-events:none;transform:translate(-3px,-2px);transition:transform .09s;filter:drop-shadow(0 3px 6px rgba(15,23,42,.35))}
      #xcur.down{transform:translate(-3px,-2px) scale(.85)}
      .xrip{position:fixed;z-index:98;pointer-events:none;width:16px;height:16px;border-radius:50%;border:2.5px solid #0f766e;transform:translate(-50%,-50%);animation:xrip .5s cubic-bezier(.2,.8,.2,1) forwards}
      @keyframes xrip{to{transform:translate(-50%,-50%) scale(3.4);opacity:0}}`;
    document.head.appendChild(st);
    const c = document.createElement('div');
    c.id = 'xcur';
    c.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 2.5 19.5 13l-7 1.2-3.6 6.6z" fill="#0b1324" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.body.appendChild(c);
  });
}
let cx = W * 0.62, cy = H * 0.55;
async function moveTo(x, y, ms = 480) {
  const steps = Math.max(8, Math.round(ms / 16)), sx = cx, sy = cy;
  for (let i = 1; i <= steps; i++) {
    const k = i / steps, e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
    cx = sx + (x - sx) * e; cy = sy + (y - sy) * e;
    await page.evaluate((px, py) => { const c = document.getElementById('xcur'); if (c) { c.style.left = `${px}px`; c.style.top = `${py}px`; } }, cx, cy);
    await sleep(ms / steps);
  }
}
async function click(sel, after = 300, ms = 500) {
  const box = await page.evaluate((s) => { const el = document.querySelector(s); if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, sel);
  if (!box) throw new Error(`missing ${sel}`);
  await moveTo(box.x, box.y, ms);
  await page.evaluate((px, py) => { document.getElementById('xcur')?.classList.add('down'); const r = document.createElement('div'); r.className = 'xrip'; r.style.left = `${px}px`; r.style.top = `${py}px`; document.body.appendChild(r); setTimeout(() => r.remove(), 520); }, box.x, box.y);
  await sleep(85);
  await page.click(sel);
  await page.evaluate(() => document.getElementById('xcur')?.classList.remove('down'));
  await sleep(after);
}
async function smoothScroll(containerSel, target, ms = 850) {
  await page.evaluate((cSel, tgt, dur) => new Promise((done) => {
    const el = document.querySelector(cSel); if (!el) return done();
    const y0 = el.scrollTop, t0 = performance.now();
    const y1 = typeof tgt === 'string'
      ? Math.max(0, (document.querySelector(tgt)?.getBoundingClientRect().top ?? 0) - el.getBoundingClientRect().top + el.scrollTop - 80)
      : tgt;
    const tick = () => {
      const k = Math.min(1, (performance.now() - t0) / dur);
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      el.scrollTop = y0 + (y1 - y0) * e;
      if (k < 1) requestAnimationFrame(tick); else done();
    };
    tick();
  }), containerSel, target, ms);
}

const settled = () => until(() => !document.querySelector('#exec.show') && !window.enact.state.busy.compile && !window.enact.state.busy.swarm && !window.enact.state.busy.opinion && !window.enact.state.busy.patch, 120000);
const swarmSettled = () => until(() => window.enact.state.swarm.result && window.enact.state.opinion && !document.querySelector('#exec.show') && !window.enact.state.busy.swarm && !window.enact.state.busy.opinion, 120000);
const caption = (k, t) => page.evaluate((a, b) => window.enact.caption(a, b), k, t ?? '');
const card = (o) => page.evaluate((x) => { const c = document.getElementById('xcur'); if (c) c.style.display = x ? 'none' : ''; window.enact.card(x); }, o);
const until = (fn, timeout = 90000) => page.waitForFunction(fn, { timeout, polling: 100 });
const t0 = Date.now();
const mark = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);

// ── the walkthrough ──
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await until(() => document.querySelector('[data-open="delhi-grap"]') && document.querySelector('.lawcmp') && document.querySelector('.lwall'));
await sleep(2400); // tiles + crowd settle behind the gallery
await installCursor();
await page.evaluate(() => { const h = document.getElementById('home'); if (h) { h.style.transition = 'opacity .35s ease'; h.style.opacity = '0'; } });
await card({
  title: 'Compile a law. Run it on a city. Before it is passed.',
  sub: 'Enact compiles real Indian policy documents into executable code, runs them on thousands of synthetic residents, surfaces loopholes, and shows what a law means for you.',
  foot: ['Breakthrough prize · Claude Build Day, New Delhi', '11 official Indian laws · runs in your browser'],
});
await sleep(500);
recording = true;
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });

mark('intro');
await sleep(3400);
await page.evaluate(() => { const h = document.getElementById('home'); if (h) h.style.opacity = '1'; });
await card(null);
await sleep(1100);

mark('gallery');
await moveTo(960, 540, 600);
await sleep(900);
await smoothScroll('#home', '.lawcmp', 950);
await sleep(1600);
await smoothScroll('#home', '.lwall', 950);
await sleep(1800);
await smoothScroll('#home', 0, 800);
await sleep(400);
await click('[data-open="delhi-grap"]', 250, 580);

mark('delhi');
await caption('1 · Law → code → V8', 'Opus 5.5 compiles both versions of Delhi’s GRAP rules into one program. Every rule quotes the official text verbatim');
await until(() => document.querySelector('#exec.show'));
await until(() => document.querySelector('#exec.show .exec-card.is-done'));
await caption('Verified before it runs', '36/36 verbatim quotes · 36/36 clause test cases · 10,000 residents executed in milliseconds');
await settled();
await sleep(600);

mark('sectors');
await caption('Explore every angle', 'Click any sector, income fifth or district — the 3D map filters live');
await click('.ic[data-tab="sectors"] .icv', 1000);
await click('#drawer .tmc', 1700);
await click('.ic[data-tab="income"] .icv', 1900);

mark('swarm');
await caption('2 · Interview the city', 'One agent per district interviews 166 residents, each briefed only with their compiled legal outcome');
await click('.ic[data-tab="voices"] .icv', 300);
await until(() => document.querySelector('#exec.show .exec-card.exec-op'), 90000);
await caption('From 166 interviews to 10,000 people', 'Opus writes a behaviour model, scores it on held-out interviews (45/47 = 96%), then runs it on everyone');
await swarmSettled();
await sleep(900);

mark('loopholes');
await caption('Loopholes found in the text', 'Gaps residents say they will exploit, tied back to exact clauses');
await click('.ic[data-tab="loopholes"] .icv', 600);
await click('#drawer [data-loop="0"]', 2200);

mark('provenance');
await caption('Full provenance', 'Every number traces back to a resident, the rule that fired, and the exact PDF clause');
await click('[data-strip="people"]', 700);
await click('#strip .face', 1800);
await click('#drawer .rid', 2000);
await click('#close', 250);
await click('[data-strip="insights"]', 350);

mark('trust');
await caption('3 · Can you trust it?', 'Same documents, same 36 clause tests, other models. Rings show residents Haiku 4.5 gets wrong');
await click('.ic[data-tab="trust"] .icv', 700);
await click('[data-act="showgap"]', 2300).catch(() => {});

mark('india-me');
await caption('4 · What does this do to me?', 'India’s Union Budget tax law on 8,160 taxpayers. Now edit your own profile — the compiled law reruns in your browser');
await click('#close', 250);
await click('#tohome', 700);
await click('[data-open="india-budget"]', 250, 560);
await until(() => document.querySelector('#exec.show .exec-card.is-done'), 60000);
await settled();
await sleep(500);
await click('.ic[data-tab="me"] .icv', 700);
await until(() => document.querySelector('#meresult .meres b'));
await click('input[data-mef="monthlyIncomeINR"]', 250, 480);
await page.evaluate(() => {
  const inp = document.querySelector('input[data-mef="monthlyIncomeINR"]');
  if (inp) { inp.focus(); inp.select(); }
});
await page.type('input[data-mef="monthlyIncomeINR"]', '100000', { delay: 45 });
await sleep(1400);

mark('share');
await caption('Share any finding', 'One click generates a 1200×630 card and a deep link back to this exact profile or loophole');
await click('#dshare', 400);
await until(() => document.querySelector('#modal .shimg img')?.complete);
await sleep(1900);
await click('#shx', 300);

mark('amend');
await caption('5 · Amend it in plain English', 'Type a change. Enact compiles Version C and reruns all 8,160 taxpayers across India');
await click('.ic[data-tab="change"] .icv', 600);
await click('#amend', 200);
await page.type('#amend', 'In the new regime no income tax is payable up to a total income of Rs 15,00,000, with marginal relief above it.', { delay: 11 });
await sleep(300);
await click('[data-act="patch"]', 250);
await until(() => document.querySelector('#exec.show'), 60000);
await caption('Version C live across India', 'Taxpayers who come out ahead under the ₹15L zero-tax amendment turn emerald green');
await until(() => document.querySelector('#exec.show .exec-card.is-done'), 60000);
await settled();
await sleep(2000);

mark('gst-and-upload');
await caption('11 real laws — or bring your own', 'GST 2.0 rate cuts, Labour Codes, Odd-Even, EV Policy, Online Gaming, UPS, PM-KISAN — or drop any PDF');
await click('#close', 200);
await click('#tohome', 600);
await click('[data-open="studio-87c4f9b8e21d"]', 250, 560);
await until(() => document.querySelector('#exec.show .exec-card.is-done'), 60000);
await settled();
await sleep(1500);
await click('#uploadbtn', 1900);
await click('#doccancel', 300);

mark('end');
await caption('');
await card({
  title: 'Enact',
  sub: 'Compile a law. Run it on a city. Before it is passed.',
  foot: ['github.com/shrreku/enact', '11 official Indian laws · runs in your browser', 'Built with Claude'],
});
await sleep(3800);

recording = false;
await cdp.send('Page.stopScreencast');
await browser.close();

// ── encode: real per-frame durations → constant 30 fps, 1080p, crisp & X-ready ──
const lines = [];
let total = 0;
for (let i = 0; i < frames.length; i++) {
  const dt = i < frames.length - 1 ? frames[i + 1].ts - frames[i].ts : 1 / 30;
  const d = Math.min(0.4, Math.max(0.01, Number.isFinite(dt) ? dt : 1 / 30));
  total += d;
  lines.push(`file '${frames[i].file}'`, `duration ${d.toFixed(4)}`);
}
lines.push(`file '${frames.at(-1).file}'`);
const list = path.join(FRAMES, 'frames.txt');
fs.writeFileSync(list, lines.join('\n') + '\n');
console.log(`captured ${frames.length} frames over ${total.toFixed(1)}s, encoding → ${OUT}`);
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
  '-vf', 'fps=30,format=yuv420p',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '21', '-maxrate', '8M', '-bufsize', '16M',
  '-profile:v', 'high', '-movflags', '+faststart', OUT,
], { stdio: 'inherit' });
const mb = fs.statSync(OUT).size / 1048576;
console.log(`done: ${OUT} · ${mb.toFixed(1)} MB (${total.toFixed(1)}s)`);

execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
  '-vf', 'fps=30,format=yuv420p',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '25', '-maxrate', '3.5M', '-bufsize', '7M',
  '-profile:v', 'high', '-movflags', '+faststart', OUT_LIGHT,
], { stdio: 'inherit' });
const mbLight = fs.statSync(OUT_LIGHT).size / 1048576;
console.log(`done: ${OUT_LIGHT} · ${mbLight.toFixed(1)} MB`);
fs.rmSync(FRAMES, { recursive: true, force: true });
