// Records a complete, smooth 1600x900 (16:9) HD video demo of Enact using real browser interaction + CDP screencast + ffmpeg.
// Usage: node scripts/record-demo.mjs [outPath]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const OUT = path.resolve(process.argv[2] ?? 'demo/enact-demo.mp4');
const FRAMES_DIR = '/tmp/enact-demo-frames';
const URL = 'http://127.0.0.1:5175/';
const W = 1600;
const H = 900;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
fs.mkdirSync(FRAMES_DIR, { recursive: true });
fs.mkdirSync(path.dirname(OUT), { recursive: true });

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: [
    '--use-angle=metal',
    '--enable-unsafe-swiftshader',
    `--window-size=${W},${H}`,
    '--autoplay-policy=no-user-gesture-required',
  ],
  defaultViewport: { width: W, height: H, deviceScaleFactor: 1 },
});

const page = await browser.newPage();
const cdp = await page.createCDPSession();

// Inject subtle cursor + click ripple + editorial chapter pill (never overlaps HUD/drawer/exec).
async function installOverlay() {
  await page.evaluate(() => {
    if (document.getElementById('demo-hud-style')) return;
    const st = document.createElement('style');
    st.id = 'demo-hud-style';
    st.textContent = `
      #demo-chapter {
        position: fixed; left: 16px; top: 236px; z-index: 25;
        display: inline-flex; align-items: center; gap: 9px;
        max-width: 452px; padding: 8px 13px; border-radius: 14px;
        background: rgba(15, 23, 42, 0.88); color: #f8fafc;
        border: 1px solid rgba(255, 255, 255, 0.14);
        backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.28);
        font: 500 12px/1.35 Inter, system-ui, sans-serif;
        opacity: 0; transform: translateY(-4px);
        transition: opacity 280ms ease, transform 280ms ease;
        pointer-events: none;
      }
      #demo-chapter.show { opacity: 1; transform: translateY(0); }
      #demo-chapter b {
        font-family: 'JetBrains Mono', ui-monospace, monospace;
        font-size: 10.5px; font-weight: 700; letter-spacing: 0.6px;
        padding: 2px 6px; border-radius: 6px;
        background: rgba(45, 212, 191, 0.18); color: #2dd4bf;
        flex: none;
      }
      #demo-cursor {
        position: fixed; left: -40px; top: -40px; z-index: 30;
        width: 18px; height: 18px; border-radius: 50%;
        background: rgba(15, 23, 42, 0.82);
        border: 2.5px solid #ffffff;
        box-shadow: 0 3px 12px rgba(15, 23, 42, 0.45);
        transform: translate(-50%, -50%);
        pointer-events: none;
        transition: transform 110ms ease;
      }
      #demo-cursor.down { transform: translate(-50%, -50%) scale(0.76); }
      .demo-ripple {
        position: fixed; z-index: 29; pointer-events: none;
        width: 14px; height: 14px; border-radius: 50%;
        border: 2.5px solid #0f766e;
        transform: translate(-50%, -50%) scale(0.8);
        opacity: 0.95;
        animation: demoRipple 520ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
      }
      @keyframes demoRipple {
        to { transform: translate(-50%, -50%) scale(3.4); opacity: 0; }
      }
    `;
    document.head.appendChild(st);
    const ch = document.createElement('div');
    ch.id = 'demo-chapter';
    document.body.appendChild(ch);
    const cur = document.createElement('div');
    cur.id = 'demo-cursor';
    document.body.appendChild(cur);
  });
}

async function setChapter(step, text) {
  await page.evaluate(
    ([s, t]) => {
      const el = document.getElementById('demo-chapter');
      if (!el) return;
      if (!t) { el.className = ''; return; }
      el.innerHTML = `<b>${s}</b><span>${t}</span>`;
      el.className = 'show';
    },
    [step, text],
  );
}

let cx = W * 0.5;
let cy = H * 0.5;

async function moveCursorTo(x, y, ms = 420) {
  const steps = Math.max(8, Math.round(ms / 24));
  const sx = cx;
  const sy = cy;
  for (let i = 1; i <= steps; i++) {
    const k = i / steps;
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    cx = sx + (x - sx) * e;
    cy = sy + (y - sy) * e;
    await page.evaluate(([px, py]) => {
      const c = document.getElementById('demo-cursor');
      if (c) { c.style.left = `${px}px`; c.style.top = `${py}px`; }
    }, [cx, cy]);
    await sleep(ms / steps);
  }
}

async function clickSmooth(selector, pauseAfter = 350) {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, selector);
  if (!box) throw new Error(`Missing selector: ${selector}`);
  await moveCursorTo(box.x, box.y, 380);
  await page.evaluate(([px, py]) => {
    const c = document.getElementById('demo-cursor');
    c?.classList.add('down');
    const rip = document.createElement('div');
    rip.className = 'demo-ripple';
    rip.style.left = `${px}px`;
    rip.style.top = `${py}px`;
    document.body.appendChild(rip);
    setTimeout(() => rip.remove(), 560);
  }, [box.x, box.y]);
  await sleep(110);
  await page.click(selector);
  await page.evaluate(() => document.getElementById('demo-cursor')?.classList.remove('down'));
  if (pauseAfter) await sleep(pauseAfter);
}

async function scrollDrawer(toTop, ms = 550) {
  await page.evaluate(
    ([target, dur]) => new Promise((done) => {
      const el = document.querySelector('#drawer .scroll');
      if (!el) { done(); return; }
      const start = el.scrollTop;
      const t0 = performance.now();
      const tick = () => {
        const k = Math.min(1, (performance.now() - t0) / dur);
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        el.scrollTop = start + (target - start) * e;
        if (k < 1) requestAnimationFrame(tick); else done();
      };
      tick();
    }),
    [toTop, ms],
  );
}

// Track screencast frames with exact wall-clock timestamps (paused cleanly during static server-compute waits)
const frames = [];
let frameIdx = 0;
let recording = false;
let pauseStartedAt = 0;
let pausedTotal = 0;

function pauseRec() {
  if (!recording) return;
  recording = false;
  pauseStartedAt = Date.now() / 1000;
}
function resumeRec() {
  if (recording) return;
  if (pauseStartedAt > 0) {
    pausedTotal += Math.max(0, Date.now() / 1000 - pauseStartedAt);
    pauseStartedAt = 0;
  }
  recording = true;
}

cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  try {
    await cdp.send('Page.screencastFrameAck', { sessionId });
  } catch { /* closing */ }
  if (!recording) return;
  const idx = ++frameIdx;
  const file = path.join(FRAMES_DIR, `f${String(idx).padStart(5, '0')}.jpg`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  frames.push({ file, ts: (metadata?.timestamp || Date.now() / 1000) - pausedTotal });
});

/** Pauses through silent server V8 pre-compute, records ~3s of live code streaming, and resumes cleanly on #exec. */
async function waitThroughCompileToExec(timeoutMs = 90000) {
  pauseRec();
  await page.waitForFunction(
    () => (document.querySelector('#console pre')?.textContent?.trim().length ?? 0) > 120 || document.getElementById('exec')?.classList.contains('show'),
    { timeout: timeoutMs },
  );
  resumeRec();
  const alreadyExec = await page.evaluate(() => document.getElementById('exec')?.classList.contains('show'));
  if (!alreadyExec) {
    await sleep(3000); // show ~3s of real code streaming
    pauseRec();
    await page.waitForSelector('#exec.show .exec-card:not(.exec-op)', { timeout: timeoutMs });
    resumeRec();
  }
}

console.log('Opening Enact at', URL);
await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#runall:not([disabled])', { timeout: 20000 });
await sleep(1800);
await installOverlay();

// Start recording
recording = true;
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
const recStart = Date.now();
const mark = (msg) => console.log(`[${((Date.now() - recStart) / 1000).toFixed(1)}s] ${msg}`);

// ── 1. Opening hero view (Delhi-NCR, 10,000 residents)
mark('1. Opening view');
await setChapter('ENACT', 'Compile a real law into code and run it on 10,000 synthetic residents.');
await sleep(2200);

// ── 2. Click Run -> Compile Law → Code stream
mark('2. Compile Law -> Code');
await setChapter('01 · COMPILE', 'Opus 5.5 reads both official CAQM GRAP PDFs and compiles them into one JS function.');
await clickSmooth('#runall', 150);
await waitThroughCompileToExec(90000);
mark('3. Live execution on 10,000 residents');
await setChapter('02 · EXECUTE', 'Compiled law runs in V8 over all 10,000 residents while outcomes sweep 3D Delhi.');
await page.waitForFunction(() => !document.getElementById('exec')?.classList.contains('show'), { timeout: 30000 });

// ── 4. Swarm running (18 parallel Sonnet 5.5 district workers)
await page.waitForSelector('#drawer.open .workers', { timeout: 20000 });
mark('4. 18-district resident swarm');
await setChapter('03 · SWARM', '18 parallel Sonnet 5.5 district workers role-play residents briefed with their exact legal outcome.');

// Wait for Opinion execution card (.exec-op)
await page.waitForSelector('#exec.show .exec-card.exec-op', { timeout: 30000 });
mark('5. Animated opinion model predict()');
await setChapter('04 · OPINION MODEL', 'Opus 5.5 fits predict() on 119 interviews (96% held-out accuracy) and runs it on all 10,000.');
await page.waitForFunction(() => !document.getElementById('exec')?.classList.contains('show'), { timeout: 25000 });
await sleep(1600);

// ── 6. Impact breakdown + click flipped resident + click rule citation
mark('6. Impact & Resident diff');
await setChapter('05 · IMPACT', 'Deterministic breakdown by occupation, district, income, and exact clause flips.');
await clickSmooth('[data-dock="flips"]', 1400);
await scrollDrawer(520, 700);
await sleep(1000);
await scrollDrawer(1200, 700);
await sleep(600);

// Click the first changed individual to fly the 3D camera to them
await setChapter('06 · RESIDENT', 'Click any resident to fly to them, see what changed, and read their Hinglish reaction.');
await clickSmooth('#drawer .loop[data-pick]', 2200);
await scrollDrawer(240, 600);
await sleep(1200);

// Click a rule ID chip to jump to Law -> Code with verbatim verified quote
mark('7. Law as code + verified quotes');
await setChapter('07 · VERIFIED QUOTES', 'Every compiled rule links straight to code and a character-verified excerpt from the PDF.');
await clickSmooth('#drawer .rid', 2200);

// ── 8. Stress-test the swarm-drafted amendment (Version C via GPT-6.2 Sol)
mark('8. Compile amendment as Version C');
await setChapter('08 · AMEND (vC)', 'Swarm loopholes + AI-drafted amendment compiled by GPT-6.2 Sol as Version C.');
await clickSmooth('[data-dock="swarm"]', 700);
await scrollDrawer(1250, 750);
await sleep(900);
await clickSmooth('#patch', 150);
// Pause through server-side 120k V8 evaluation, show 3s of GPT-6.2 Sol code streaming, then jump straight into #exec
await waitThroughCompileToExec(90000);
await setChapter('08 · AMEND (vC)', 'GPT-6.2 Sol Version C (45/45 quotes) executes live over 10,000 residents — 255 flip.');
await page.waitForFunction(() => !document.getElementById('exec')?.classList.contains('show'), { timeout: 30000 });
await sleep(1400);

// ── 9. Other models scoreboard & Haiku error rings on 3D map
mark('9. Model Gap & Cross-Check');
await setChapter('09 · MODEL GAP', 'Same documents, same 36 hand-written tests — ring the residents Haiku 4.5 misclassifies.');
await clickSmooth('[data-dock="gap"]', 1200);
await clickSmooth('#showgap', 1600);
await scrollDrawer(420, 650);
await sleep(1000);
await clickSmooth('#showgap', 300);

// ── 10. Switch to All-India Union Budget (8,160 taxpayers)
mark('10. All-India Union Budget');
await setChapter('10 · ALL-INDIA BUDGET', 'Same engine on Finance Bill 2024 vs 2025 across 8,160 taxpayers in every Indian state.');
await clickSmooth('#close', 300);
await page.select('#scn', 'india-budget');
await page.waitForFunction(() => document.getElementById('tr')?.textContent?.includes('8,160') && !document.getElementById('runall')?.hasAttribute('disabled'), { timeout: 15000 });
await sleep(1400);
await clickSmooth('#runall', 150);
await waitThroughCompileToExec(85000);
await sleep(3600);
// Skip gently after showing India sweep mid-flight so the total video stays tight!
await clickSmooth('#exec .exec-close', 500);
// Wait for India opinion execution card
await page.waitForSelector('#exec.show .exec-card.exec-op', { timeout: 45000 });
await setChapter('10 · ALL-INDIA OPINION', 'predict() runs across 8,160 Indian taxpayers (79% held-out accuracy vs 46% baseline).');
await sleep(4200);
await clickSmooth('#exec .exec-close', 600);
// Show India Sonnet 5.5 Independent Cross-Check
await clickSmooth('[data-dock="gap"]', 700);
await scrollDrawer(720, 550);
await clickSmooth('[data-cross]', 1800);
await setChapter('11 · CROSS-CHECK', 'Independent Sonnet 5.5 compile agrees on 7,751/8,160 and surfaces real FD-interest edge cases.');
await scrollDrawer(1050, 600);
await sleep(1800);

// ── 12. Scenario Studio: unseen official document built from scratch
mark('12. Scenario Studio');
await setChapter('12 · SCENARIO STUDIO', 'Upload any unseen law — the model designs the resident schema, generator, and rule engine.');
await clickSmooth('#adddoc', 500);
await clickSmooth('[data-mode="new"]', 1600);
await clickSmooth('#doccancel', 300);
await clickSmooth('#close', 300);
await page.select('#scn', 'studio-24b4c8131ef4');
await page.waitForFunction(() => document.getElementById('tr')?.textContent?.includes('5,000') && !document.getElementById('runall')?.hasAttribute('disabled'), { timeout: 15000 });
await sleep(1100);
await clickSmooth('#runall', 150);
await waitThroughCompileToExec(60000);
await setChapter('12 · LIVE STUDIO RUN', 'Delhi End-of-Life Vehicles (CAQM Dir. 89): 5,000 generated residents, 7/7 quotes, GPT-6.2 Sol.');
// Let ELV execute cleanly to its green Complete banner over the emerald 3D Delhi wards
await page.waitForSelector('#exec.show .exec-card.is-done', { timeout: 25000 });
await sleep(2200);
await setChapter('ENACT', 'github.com/shrreku/enact — compile the law, run it on a city.');
await sleep(1600);

// Stop recording
recording = false;
await cdp.send('Page.stopScreencast');
await browser.close();
console.log(`Captured ${frames.length} frames over ${((Date.now() - recStart) / 1000).toFixed(1)}s`);

if (frames.length < 10) throw new Error('Too few frames captured');

// Build ffmpeg concat list with real per-frame durations
const lines = [];
for (let i = 0; i < frames.length; i++) {
  const dt = i < frames.length - 1 ? frames[i + 1].ts - frames[i].ts : 1 / 30;
  const clamped = Math.min(0.45, Math.max(0.016, Number.isFinite(dt) ? dt : 1 / 30));
  lines.push(`file '${frames[i].file}'`);
  lines.push(`duration ${clamped.toFixed(4)}`);
}
lines.push(`file '${frames[frames.length - 1].file}'`);
const concatFile = path.join(FRAMES_DIR, 'frames.txt');
fs.writeFileSync(concatFile, lines.join('\n') + '\n');

console.log('Encoding H.264 MP4 ->', OUT);
execFileSync(
  'ffmpeg',
  [
    '-y',
    '-f', 'concat',
    '-safe', '0',
    '-i', concatFile,
    '-vf', 'fps=30,scale=1600:900:flags=lanczos',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '19',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    OUT,
  ],
  { stdio: 'inherit' },
);

const stat = fs.statSync(OUT);
const dur = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', OUT], { encoding: 'utf8' }).trim();
console.log(`DONE: ${OUT} (${(stat.size / (1024 * 1024)).toFixed(2)} MB, ${Number(dur).toFixed(1)}s)`);
fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
