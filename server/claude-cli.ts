// LIVE_PROVIDER=claude-cli: live calls go through the local `claude` CLI and its logged-in subscription instead of
// an API key. For seeding saved answers from a developer machine; never part of the static site.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface Call { model: string; system: string; user: string; effort?: string; format?: unknown }

// A neutral working folder, so no project instructions or memory reach the model.
const CWD = fs.mkdtempSync(path.join(os.tmpdir(), 'enact-cli-'));
const MAX = Number(process.env.CLI_CONCURRENCY ?? 6);
let running = 0;
const queue: (() => void)[] = [];
const slot = () => new Promise<void>((r) => { if (running < MAX) { running++; r(); } else queue.push(() => { running++; r(); }); });
const free = () => { running--; queue.shift()?.(); };

const LIMIT = /hit your .*limit|usage limit|out of usage|rate.?limit|overloaded/i;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The subscription has a rolling usage limit: when it is hit, wait for it to reset and try again (seeding runs unattended). */
export async function callClaudeCli(c: Call): Promise<{ text: string; inputTokens: number; outputTokens: number; model: string }> {
  for (let attempt = 0; ; attempt++) {
    try { return await callOnce(c); } catch (e) {
      const msg = String((e as Error).message);
      if (!LIMIT.test(msg) || attempt >= 40) throw e;
      console.warn(`[claude-cli] ${msg.slice(0, 120)} — waiting 10 min (attempt ${attempt + 1})`);
      await wait(10 * 60_000);
    }
  }
}

async function callOnce(c: Call): Promise<{ text: string; inputTokens: number; outputTokens: number; model: string }> {
  const args = ['-p', '--model', c.model, '--system-prompt', c.system, '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--setting-sources', ''];
  if (c.effort) args.push('--effort', c.effort);
  const fmt = c.format as { type?: string; schema?: unknown } | undefined;
  if (fmt?.type === 'json_schema' && fmt.schema) args.push('--json-schema', JSON.stringify(fmt.schema));
  await slot();
  try {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // use the subscription login
    const out = await new Promise<string>((resolve, reject) => {
      const p = spawn('claude', args, { cwd: CWD, env, stdio: ['pipe', 'pipe', 'pipe'] });
      let so = '', se = '';
      p.stdout.on('data', (d) => (so += d));
      p.stderr.on('data', (d) => (se += d));
      p.on('error', reject);
      p.on('close', (code) => {
        if (code === 0) return resolve(so);
        let why = (se || so).slice(0, 300);
        try { const j = JSON.parse(so); if (j.result) why = String(j.result).slice(0, 300); } catch { /* not JSON */ }
        reject(new Error(`claude CLI exited ${code}: ${why}`));
      });
      p.stdin.end(c.user);
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = JSON.parse(out) as any;
    if (r.is_error || r.subtype !== 'success') throw new Error(`claude CLI: ${String(r.result ?? r.subtype).slice(0, 300)}`);
    const text = r.structured_output !== undefined && r.structured_output !== null ? JSON.stringify(r.structured_output) : String(r.result ?? '');
    // The CLI also calls a small model for its own housekeeping; the answer comes from the model asked for.
    const models = Object.keys(r.modelUsage ?? {});
    const model = models.find((m) => m === c.model || m.startsWith(c.model)) ?? c.model;
    return { text, inputTokens: Number(r.usage?.input_tokens ?? 0) + Number(r.usage?.cache_creation_input_tokens ?? 0) + Number(r.usage?.cache_read_input_tokens ?? 0), outputTokens: Number(r.usage?.output_tokens ?? 0), model };
  } finally { free(); }
}
