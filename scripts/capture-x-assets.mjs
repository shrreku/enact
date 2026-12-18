// Captures high-res 16:9 screenshots and native 1200×630 share cards for X, plus refreshes README screenshots.
// Usage: node scripts/capture-x-assets.mjs [--port 5187] [--out demo/x-kit]
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PORT = arg('--port', '5187');
const OUT = path.resolve(arg('--out', 'demo/x-kit'));
const DOCS = path.resolve('docs/screenshots');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(DOCS, { recursive: true });

const W = 1600, H = 900;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--use-angle=metal', '--enable-unsafe-swiftshader', `--window-size=${W},${H}`, '--hide-scrollbars'],
  defaultViewport: { width: W, height: H, deviceScaleFactor: 2 },
});

const page = await browser.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
const until = (fn, timeout = 90000) => page.waitForFunction(fn, { timeout, polling: 100 });
const settled = () => until(() => !document.querySelector('#exec.show') && !window.enact.state.busy.compile && !window.enact.state.busy.swarm && !window.enact.state.busy.opinion && !window.enact.state.busy.patch, 120000);
const swarmSettled = () => until(() => window.enact.state.swarm.result && window.enact.state.opinion && !document.querySelector('#exec.show') && !window.enact.state.busy.swarm && !window.enact.state.busy.opinion, 120000);
const shot = async (name) => {
  const dest = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: dest });
  console.log('saved', path.relative(process.cwd(), dest));
  return dest;
};

async function saveShareCard(name) {
  await page.click('#dshare');
  await until(() => {
    const img = document.querySelector('#modal .shimg img');
    return img && img.complete && img.naturalWidth > 0;
  });
  await sleep(200);
  const b64 = await page.evaluate(() => {
    const img = document.querySelector('#modal .shimg img');
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  });
  const dest = path.join(OUT, `${name}.png`);
  fs.writeFileSync(dest, Buffer.from(b64, 'base64'));
  console.log('saved share card', path.relative(process.cwd(), dest));
  await page.click('#shx');
  await sleep(200);
}

async function scrollHomeTo(sel, pad = 28) {
  await page.evaluate((s, p) => {
    const home = document.getElementById('home');
    const el = document.querySelector(s);
    if (!home || !el) return;
    const h2 = el.previousElementSibling?.previousElementSibling ?? el;
    home.scrollTop = Math.max(0, h2.getBoundingClientRect().top - home.getBoundingClientRect().top + home.scrollTop - p);
  }, sel, pad);
  await sleep(400);
}

// 1. Home: Hero + Gallery (tiny scroll so the full top row of cards + "What it means for me" fits cleanly)
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await until(() => document.querySelector('.lawcmp') && document.querySelector('.lwall'));
await sleep(2400);
await page.evaluate(() => { document.getElementById('home').scrollTop = 26; });
await sleep(200);
const heroPath = await shot('01-hero-gallery');
fs.copyFileSync(heroPath, path.join(DOCS, 'enact-hero.png'));

// 2. Home: Compare the laws
await scrollHomeTo('.lawcmp', 28);
await shot('02-compare-laws');

// 3. Home: Loophole wall
await scrollHomeTo('.lwall', 28);
await shot('03-loophole-wall');

// 4. Delhi GRAP: Honest execution card (frozen at Complete state)
await page.evaluate(() => { document.getElementById('home').scrollTop = 0; });
await sleep(200);
await page.click('[data-open="delhi-grap"]');
await until(() => document.querySelector('#exec.show .exec-card.is-done'));
await sleep(250);
await shot('04-delhi-compile-run');
await settled();
await sleep(600);

// 5. Delhi GRAP: Run swarm + opinion, then capture unobstructed 3D map + Loopholes + Share Card
await page.click('.ic[data-tab="voices"] .icv');
await swarmSettled();
await sleep(600);
await page.click('.ic[data-tab="loopholes"] .icv');
await until(() => document.querySelector('#drawer [data-loop="0"]'));
await page.click('#drawer [data-loop="0"]');
await sleep(900);
const delhiPath = await shot('05-delhi-map-loopholes');
fs.copyFileSync(delhiPath, path.join(DOCS, 'enact-delhi.png'));
await saveShareCard('10-share-card-grap-loophole');

// 6. Delhi GRAP: Behaviour model (45/47 = 96% held-out) on 3D map
await page.click('.ic[data-tab="behaviour"] .icv');
await sleep(400);
const opBtn = await page.$('[data-act="opmap"]:not(.on)');
if (opBtn) await opBtn.click();
await sleep(900);
const opPath = await shot('06-delhi-opinion-96');
fs.copyFileSync(opPath, path.join(DOCS, 'enact-opinion.png'));

// 7. India Budget: "What does it do to me?" + Share Card
async function openSettled(id) {
  await page.click(`[data-open="${id}"]`);
  await until(() => document.querySelector('#exec.show') || window.enact.state.compiled.B, 30000);
  await until(() => window.enact.state.compiled.B && !document.querySelector('#exec.show') && !window.enact.state.busy.compile, 120000);
  await sleep(600);
}

await page.click('#close');
await sleep(250);
await page.click('#tohome');
await until(() => document.querySelector('[data-open="india-budget"]'));
await sleep(300);
await openSettled('india-budget');
await page.click('.ic[data-tab="me"] .icv');
await until(() => document.querySelector('#meresult .meres b'));
await page.evaluate(() => {
  const inp = document.querySelector('input[data-mef="monthlyIncomeINR"]');
  if (inp) {
    inp.value = '100000';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
await sleep(700);
await shot('07-budget-what-does-it-do-to-me');
await saveShareCard('11-share-card-budget-me');

// 8. India Budget: Plain-English Amendment (Version C)
await page.click('.ic[data-tab="change"] .icv');
await until(() => document.querySelector('#amend'));
await page.evaluate(() => {
  const el = document.querySelector('#amend');
  el.value = 'In the new regime no income tax is payable up to a total income of Rs 15,00,000, with marginal relief above it.';
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(350);
await page.evaluate(() => document.querySelector('[data-act="patch"]')?.click());
await until(() => document.querySelector('#exec.show') || window.enact.state.compiled.C, 60000);
await until(() => window.enact.state.compiled.C && !document.querySelector('#exec.show') && !window.enact.state.busy.patch, 120000);
await sleep(900);
const indiaPath = await shot('08-budget-amendment-vC');
fs.copyFileSync(indiaPath, path.join(DOCS, 'enact-india.png'));

// 9. India GST 2.0 rate cuts: Map + Loopholes + Share Card
await page.click('#close');
await sleep(250);
await page.click('#tohome');
await until(() => document.querySelector('[data-open="studio-87c4f9b8e21d"]'));
await openSettled('studio-87c4f9b8e21d');
await page.click('.ic[data-tab="voices"] .icv');
await swarmSettled();
await sleep(400);
await page.click('.ic[data-tab="loopholes"] .icv');
await until(() => document.querySelector('#drawer [data-loop="0"]'));
await page.click('#drawer [data-loop="0"]');
await sleep(900);
await shot('09-gst2-rate-cuts');
await saveShareCard('12-share-card-gst-loophole');

// 10. Delhi Odd-Even Share Card
await page.click('#close');
await sleep(250);
await page.click('#tohome');
await until(() => document.querySelector('[data-open="studio-ec369cdd90ad"]'));
await openSettled('studio-ec369cdd90ad');
await page.click('.ic[data-tab="voices"] .icv');
await swarmSettled();
await sleep(300);
await page.click('.ic[data-tab="loopholes"] .icv');
await until(() => document.querySelector('#drawer [data-loop="0"]'));
await page.click('#drawer [data-loop="0"]');
await sleep(500);
await saveShareCard('13-share-card-oddeven-loophole');

await browser.close();
console.log('all X images captured.');
