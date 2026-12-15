// Estimates spend from data/usage.jsonl at list prices ($ per million tokens). Fast-mode calls cost double and are not marked in the log.
import fs from 'node:fs';
const PRICE = { 'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-fable-5-2': [8, 40], 'claude-sonnet-4-6': [3, 15], 'claude-haiku-4-5': [1, 5] };
const by = {}; let total = 0;
for (const l of fs.readFileSync('data/usage.jsonl', 'utf8').trim().split('\n')) {
  const u = JSON.parse(l); const [pi, po] = PRICE[u.model] ?? [0, 0];
  const c = (u.in * pi + u.out * po) / 1e6; total += c;
  const b = (by[u.model] ??= { calls: 0, in: 0, out: 0, usd: 0 }); b.calls++; b.in += u.in; b.out += u.out; b.usd += c;
}
for (const [m, b] of Object.entries(by)) console.log(m, b.calls, 'calls', b.in, 'in', b.out, 'out', '$' + b.usd.toFixed(2));
console.log('total $' + total.toFixed(2), '(logged since 14:40; add about $1.05 for the two warm-up compiles that ran in fast mode)');
