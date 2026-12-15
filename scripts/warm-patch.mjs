// Compiles "version B + a change" as version C exactly as the app does. Usage: node scripts/warm-patch.mjs <port> <scenarioId> <@amendment | change text>
const [port, scenarioId, ...rest] = process.argv.slice(2);
const API = `http://localhost:${port}`;
async function sse(route, body, on) {
  const res = await fetch(API + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const dec = new TextDecoder(); let buf = '';
  for await (const chunk of res.body) { buf += dec.decode(chunk, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const c = buf.slice(0, i); buf = buf.slice(i + 2); if (c.startsWith('data: ')) on(JSON.parse(c.slice(6))); } }
}
const info = (await (await fetch(API + '/api/scenarios')).json()).scenarios.find((s) => s.id === scenarioId);
const ctx = Object.fromEntries(info.controls.map((c) => [c.key, c.default]));
let change = rest.join(' ');
let base;
await sse('/api/compile', { scenarioId }, (e) => { if (e.type === 'done') base = e.compiled; });
if (change === '@amendment') { let sw; await sse('/api/swarm', { scenarioId, aKey: base.A.key, bKey: base.B.key, ctx }, (e) => { if (e.type === 'done') sw = e.result; }); change = sw.synthesis.amendmentText; }
const b = info.versions.find((v) => v.id === 'B');
const text = `${b.text}\n\n---\n\nAMENDMENT TO THE ABOVE (forms part of this version and overrides any earlier clause it conflicts with)\n\n${change.trim()}`;
let set; const t0 = Date.now();
await sse('/api/compile', { scenarioId, extra: [{ id: 'C', text }] }, (e) => { if (e.type === 'done') set = e.compiled; if (e.type === 'error') console.log('error', e.error); });
if (!set?.C) { console.log('no version C'); process.exit(1); }
const k = Object.keys(set.C.crowd)[0], key = info.controls.map((c) => `${c.key}=${ctx[c.key]}`).join('&') || 'default';
const cb = set.B.crowd[key], cc = set.C.crowd[key];
let diff = 0; for (let i = 0; i < cb.status.length; i++) { if (cb.status[i] !== cc.status[i] || Object.keys(cb.flags).some((f) => cb.flags[f][i] !== cc.flags[f]?.[i]) || Object.keys(cb.amounts).some((f) => cb.amounts[f][i] !== cc.amounts[f]?.[i])) diff++; }
console.log(scenarioId, 'C:', set.C.cached ? '(cached)' : `LIVE ${((Date.now() - t0) / 1000).toFixed(0)}s`, 'rules', set.C.rules.length, 'quotes', `${set.C.stats.quotesVerified}/${set.C.stats.quotesTotal}`, 'golden A', `${set.A.golden?.passed}/${set.A.golden?.total}`, 'B', `${set.B.golden?.passed}/${set.B.golden?.total}`, 'errors', set.C.stats.runtimeErrors, set.C.stats.parseError ?? '', '| residents whose outcome differs B→C:', diff, 'of', cb.status.length, '\nCHANGE:', change.slice(0, 300));
