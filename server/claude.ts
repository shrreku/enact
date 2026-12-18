import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';

// One object for every read and write: bundlers may replace each `process.env` in a browser build with its own {}.
const env: Record<string, string | undefined> = process.env;

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Load .env from project root without overwriting already-exported env vars.
try {
  const envFile = path.join(ROOT, '.env');
  if (fs.existsSync(envFile)) {
    for (const rawLine of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
      if (!(k in env)) env[k] = v;
    }
  }
} catch { /* optional .env */ }

// Credentials resolve from the environment or the `ant auth login` profile. In the static site the visitor's own key is
// set with configureLive(), and calls go straight from their browser to the provider.
const IN_BROWSER = typeof window !== 'undefined';
let anthropic: Anthropic | null = null;
const client = () => (anthropic ??= IN_BROWSER ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, dangerouslyAllowBrowser: true }) : new Anthropic());

const FABLE = 'claude-fable-5-2';
export const LEAD = env.LEAD_MODEL ?? 'claude-opus-5-5';
export const WORKER = env.WORKER_MODEL ?? 'claude-sonnet-5-5';
/** Models the scoreboard compares the lead against, on the same prompt and documents. */
export const BASELINES = [FABLE, 'claude-sonnet-4-6', 'claude-haiku-4-5'].filter((m) => m !== LEAD);

/** OpenAI model used for live website calls when OPENAI_API_KEY is configured (saved Claude runs still replay from cache). */
export const OPENAI_MODEL = env.OPENAI_LIVE_MODEL ?? 'gpt-6.2-sol';
export const OPENAI_EFFORT = (env.OPENAI_EFFORT as 'low' | 'medium' | 'high' | undefined) ?? 'low';
const openaiLive = () => Boolean(env.OPENAI_API_KEY) && env.LIVE_PROVIDER !== 'anthropic';
// Live bindings: configureLive() updates them for every module that imports them.
export let USE_OPENAI_LIVE = openaiLive();
export let LIVE_MODEL = USE_OPENAI_LIVE ? OPENAI_MODEL : LEAD;

/** True when this host must not call a model: NO_LIVE on a server, or a static page with no visitor key. */
export const liveDisabled = () => Boolean(env.NO_LIVE) || (IN_BROWSER && !env.ANTHROPIC_API_KEY && !env.OPENAI_API_KEY);

/** Static site only: use the visitor's own key (sk-ant-… for Anthropic, anything else for OpenAI), or none. */
export function configureLive(key: string | null): void {
  delete env.ANTHROPIC_API_KEY; delete env.OPENAI_API_KEY; delete env.LIVE_PROVIDER;
  if (key) {
    if (key.startsWith('sk-ant-')) { env.ANTHROPIC_API_KEY = key; env.LIVE_PROVIDER = 'anthropic'; }
    else env.OPENAI_API_KEY = key;
  }
  anthropic = null;
  USE_OPENAI_LIVE = openaiLive();
  LIVE_MODEL = USE_OPENAI_LIVE ? OPENAI_MODEL : LEAD;
}

// Every live call is appended here, so spend can be read off after a session.
const USAGE = path.join(ROOT, 'data', 'usage.jsonl');

const TAKES_EFFORT = new Set(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-sonnet-4-6', 'claude-opus-4-8']);

export interface TextCall {
  model: string;
  system: string;
  user: string;
  maxTokens?: number;
  effort?: 'low' | 'medium' | 'high';
  fast?: boolean;
  format?: unknown; // output_config.format (Anthropic zodOutputFormat or json_schema)
  onDelta?: (text: string) => void;
}

const isOpenAIModel = (m: string) => /^(gpt-|o1|o3|o4|chatgpt-)/i.test(m);

/** Adapts Anthropic's zodOutputFormat JSON schema for OpenAI Responses API strict json_schema. */
function normalizeOpenAISchema(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(normalizeOpenAISchema);
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === '$schema') continue;
    out[k] = normalizeOpenAISchema(v);
  }
  if (Array.isArray(out.enum) && !out.type && out.enum.every((x) => typeof x === 'string')) {
    out.type = 'string';
  }
  if (out.type === 'object' && out.properties && typeof out.properties === 'object') {
    out.additionalProperties = false;
    out.required = Object.keys(out.properties as Record<string, unknown>);
  }
  return out;
}

async function callOpenAI(c: TextCall, model: string): Promise<{ text: string; inputTokens: number; outputTokens: number; model: string }> {
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY is not set');

  const body: Record<string, unknown> = {
    model,
    instructions: c.system,
    input: c.user,
    max_output_tokens: Math.min(c.maxTokens ?? 32000, 32000),
    stream: true,
  };
  const eff = OPENAI_EFFORT || c.effort;
  if (eff) body.reasoning = { effort: eff };

  if (c.format && typeof c.format === 'object') {
    const fmt = c.format as { type?: string; schema?: unknown; name?: string };
    if (fmt.type === 'json_schema' && fmt.schema) {
      body.text = {
        format: {
          type: 'json_schema',
          name: fmt.name ?? 'structured_output',
          strict: true,
          schema: normalizeOpenAISchema(fmt.schema),
        },
      };
    }
  }

  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    let msg = errText;
    try { msg = JSON.parse(errText)?.error?.message ?? errText; } catch { /* keep raw */ }
    throw new Error(`OpenAI ${model} failed (${res.status}): ${msg.slice(0, 300)}`);
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let text = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let actualModel = model;
  let incompleteReason = '';

  const handleLine = (line: string) => {
    if (!line.startsWith('data: ')) return;
    const payload = line.slice(6).trim();
    if (!payload || payload === '[DONE]') return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let ev: any;
    try { ev = JSON.parse(payload); } catch { return; }
    if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') {
      text += ev.delta;
      c.onDelta?.(ev.delta);
    } else if (ev.type === 'response.completed' || ev.type === 'response.incomplete') {
      const resp = ev.response;
      if (resp?.model) actualModel = String(resp.model);
      if (resp?.usage) {
        inputTokens = Number(resp.usage.input_tokens ?? 0);
        outputTokens = Number(resp.usage.output_tokens ?? 0);
      }
      if (!text && Array.isArray(resp?.output)) {
        for (const item of resp.output) {
          if (Array.isArray(item?.content)) {
            for (const part of item.content) {
              if (part?.type === 'output_text' && typeof part.text === 'string') text += part.text;
            }
          }
        }
      }
      if (ev.type === 'response.incomplete') {
        incompleteReason = String(resp?.incomplete_details?.reason ?? 'incomplete');
      }
    } else if (ev.type === 'response.failed' || ev.type === 'error') {
      const m = ev.response?.error?.message ?? ev.error?.message ?? ev.message ?? 'OpenAI stream error';
      throw new Error(String(m));
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      handleLine(buf.slice(0, nl).trim());
      buf = buf.slice(nl + 1);
    }
  }
  if (buf.trim()) handleLine(buf.trim());

  if (incompleteReason === 'max_output_tokens') {
    throw new Error(`${actualModel} hit max_output_tokens (${text.length} chars written)`);
  }
  if (!text.trim()) throw new Error(`${actualModel} returned an empty response`);

  try { fs.appendFileSync(USAGE, JSON.stringify({ at: new Date().toISOString(), model: actualModel, in: inputTokens, out: outputTokens }) + '\n'); } catch { /* usage log is best-effort */ }
  return { text, inputTokens, outputTokens, model: actualModel };
}

export async function callText(c: TextCall): Promise<{ text: string; inputTokens: number; outputTokens: number; model: string }> {
  // Development servers run with NO_LIVE=1: saved runs replay, and anything that would spend API credit fails loudly.
  if (env.NO_LIVE) throw new Error(`live model calls are disabled on this server (NO_LIVE=1); ${c.model} was not called`);
  if (liveDisabled()) throw new Error(`NEEDS_KEY: this answer is not saved yet, and running it live needs your own API key; ${c.model} was not called`);

  if (env.LIVE_PROVIDER === 'claude-cli' && !IN_BROWSER) {
    const { callClaudeCli } = await import(/* @vite-ignore */ `./claude-cli${'.ts'}`) as typeof import('./claude-cli');
    const r = await callClaudeCli({ model: c.model, system: c.system, user: c.user, effort: c.effort, format: c.format });
    c.onDelta?.(r.text);
    try { fs.appendFileSync(USAGE, JSON.stringify({ at: new Date().toISOString(), model: r.model, in: r.inputTokens, out: r.outputTokens, via: 'claude-cli' }) + '\n'); } catch { /* best-effort */ }
    return r;
  }
  if (isOpenAIModel(c.model)) {
    return callOpenAI(c, c.model);
  }
  if (USE_OPENAI_LIVE) {
    return callOpenAI(c, OPENAI_MODEL);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const params: any = {
    model: c.model,
    max_tokens: c.maxTokens ?? 32000,
    system: c.system,
    messages: [{ role: 'user', content: c.user }],
  };
  const oc: Record<string, unknown> = {};
  if (c.effort && TAKES_EFFORT.has(c.model)) oc.effort = c.effort;
  if (c.format) oc.format = c.format;
  if (Object.keys(oc).length) params.output_config = oc;
  if (c.model === 'claude-sonnet-4-6') params.max_tokens = 64000;
  if (c.model === 'claude-haiku-4-5') params.max_tokens = Math.min(params.max_tokens, 32000);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let stream: any;
  if (c.model === FABLE || c.model === 'claude-opus-5-5') {
    params.betas = ['server-side-fallback-2026-07-01'];
    params.fallbacks = 'default';
    if ((c.fast || env.FAST_MODE) && !env.NO_FAST) params.speed = 'fast';
    stream = client().beta.messages.stream(params);
  } else {
    stream = client().messages.stream(params);
  }
  if (c.onDelta) stream.on('text', (d: string) => c.onDelta!(d));
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error(`${c.model} declined the request`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const text = (msg.content as any[]).filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (msg.stop_reason === 'max_tokens') throw new Error(`${c.model} hit max_tokens (${text.length} chars written)`);
  try { fs.appendFileSync(USAGE, JSON.stringify({ at: new Date().toISOString(), model: c.model, in: msg.usage.input_tokens, out: msg.usage.output_tokens }) + '\n'); } catch { /* usage log is best-effort */ }
  return { text, inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens, model: msg.model };
}
