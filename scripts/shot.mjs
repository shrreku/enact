// Drives the running app in headless Chrome and saves screenshots. Usage: node scripts/shot.mjs <port> <steps...>
// steps: wait:ms | click:selector | text:button text | shot:name | select:value
import puppeteer from 'puppeteer-core';
const [port, ...steps] = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--use-angle=metal', '--enable-unsafe-swiftshader', '--window-size=1680,1000', '--autoplay-policy=no-user-gesture-required'], defaultViewport: { width: 1680, height: 1000 } });
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`[${m.type()}]`, m.text().slice(0, 300)); });
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 400)));
await page.goto(`http://localhost:${port}/`, { waitUntil: 'domcontentloaded' });
for (const s of steps) {
  const [op, ...rest] = s.split(':'); const arg = rest.join(':');
  if (op === 'wait') await new Promise((r) => setTimeout(r, Number(arg)));
  else if (op === 'click') await page.click(arg);
  else if (op === 'text') { const ok = await page.evaluate((t) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().includes(t) && !x.disabled); if (b) b.click(); return !!b; }, arg); if (!ok) console.log('no button:', arg); }
  else if (op === 'select') await page.select('#scn', arg);
  else if (op === 'beacon') await page.evaluate((id) => document.querySelector(`[data-pick="${id}"]`)?.click(), arg);
  else if (op === 'shot') { await page.screenshot({ path: `shots/${arg}.png` }); console.log('saved', arg); }
}
await browser.close();
