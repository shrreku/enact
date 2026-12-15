// Drives the API end to end for one scenario: compile → swarm → opinion (→ crosscheck). Usage: node scripts/warm.mjs <port> <scenarioId> [cross]
const [port = '8788', scenarioId = 'delhi-grap', cross] = process.argv.slice(2);
const API = `http://localhost:${port}`;
async function sse(route, body, on) {
  const res = await fetch(API + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const dec = new TextDecoder(); let buf = '';
  for await (const chunk of res.body) { buf += dec.decode(chunk, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const c = buf.slice(0, i); buf = buf.slice(i + 2); if (c.startsWith('data: ')) on(JSON.parse(c.slice(6))); } }
}
const info = (await (await fetch(API + '/api/scenarios')).json()).scenarios.find((s) => s.id === scenarioId);
const ctx = Object.fromEntries(info.controls.map((c) => [c.key, c.default]));
let compiled, swarm, opinion;
await sse('/api/compile', { scenarioId }, (e) => { if (e.type === 'done') compiled = e.compiled; if (e.type === 'error') console.log('compile error', e.error); });
for (const c of Object.values(compiled)) console.log(c.versionId, c.model, 'rules', c.rules.length, 'quotes', `${c.stats.quotesVerified}/${c.stats.quotesTotal}`, 'golden', c.golden ? `${c.golden.passed}/${c.golden.total}` : '-', c.cached ? '(cached)' : 'LIVE');
await sse('/api/swarm', { scenarioId, aKey: compiled.A.key, bKey: compiled.B.key, ctx }, (e) => { if (e.type === 'done') swarm = e.result; if (e.type === 'error' || e.type === 'worker_error') console.log(e.type, e.error); });
console.log('swarm', Object.keys(swarm.reactions).length, 'reactions', swarm.cached ? '(cached)' : 'LIVE', JSON.stringify(swarm.stats));
await sse('/api/opinion', { scenarioId, aKey: compiled.A.key, bKey: compiled.B.key, ctx, reactions: swarm.reactions }, (e) => { if (e.type === 'start') console.log('opinion start', JSON.stringify(e)); if (e.type === 'done') opinion = e.model; if (e.type === 'error') console.log('opinion error', e.error); });
if (opinion) console.log('opinion', opinion.model, opinion.cached ? '(cached)' : 'LIVE', `${opinion.ms}ms`, 'train', JSON.stringify(opinion.train), 'test', JSON.stringify(opinion.test), 'baseline', JSON.stringify(opinion.baseline), 'crowd', JSON.stringify(opinion.crowd.counts), 'errors', opinion.runtimeErrors, 'tok', opinion.inputTokens, opinion.outputTokens, '\nRATIONALE', opinion.rationale);
if (cross) { let x; await sse('/api/crosscheck', { scenarioId }, (e) => { if (e.type === 'done') x = e.result; if (e.type === 'error') console.log('cross error', e.error); }); if (x) console.log('cross', JSON.stringify({ ...x, disagreements: x.disagreements.length }), '\n', x.disagreements.slice(0, 4).map((d) => JSON.stringify(d)).join('\n')); }
