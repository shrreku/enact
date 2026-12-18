// The static site's API: the same handlers the Express server runs (server/routes.ts), run in the visitor's browser
// and reached through fetch('/api/…') exactly as before. Saved runs replay from the data bundle; live calls use the
// visitor's own key, sent only to the model provider.
import './env';
import { files, setWriteHook } from './shims/fs';
import { configureLive } from '../../../server/claude';
import { loadSavedStudios } from '../../../server/studio';
import { baselines, examples, scenarios, studioSamples, gallery, STREAMS } from '../../../server/routes';
import '../../../shared/scenarios/india-budget';

const ROOT = '/app/';
const KEY = 'enact.key';

// ── visitor key ──
export function storedKey(): string | null {
  try { return sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY); } catch { return null; }
}
export function setKey(key: string | null, remember = false): void {
  try {
    sessionStorage.removeItem(KEY); localStorage.removeItem(KEY);
    if (key) (remember ? localStorage : sessionStorage).setItem(KEY, key);
  } catch { /* private mode: key lasts for this page only */ }
  configureLive(key);
}
export const keyProvider = (k: string | null) => (!k ? null : k.startsWith('sk-ant-') ? 'Anthropic' : 'OpenAI');

// ── what the visitor's own runs saved, kept on their device ──
const DB = 'enact-local', STORE = 'files';
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function loadLocal(): Promise<void> {
  try {
    const d = await db();
    await new Promise<void>((res) => {
      const req = d.transaction(STORE).objectStore(STORE).openCursor();
      req.onsuccess = () => { const c = req.result; if (!c) { res(); return; } files.set(String(c.key), String(c.value)); c.continue(); };
      req.onerror = () => res();
    });
  } catch { /* no IndexedDB: nothing persists past this visit */ }
}
function saveLocal(p: string, text: string): void {
  db().then((d) => d.transaction(STORE, 'readwrite').objectStore(STORE).put(text, p)).catch(() => {});
}

// ── fetch('/api/…') served here ──
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (e: unknown) => json({ error: String((e as Error).message) }, (e as { status?: number }).status ?? 500);

function stream(handler: (body: unknown, emit: (e: unknown) => void) => Promise<void>, body: unknown): Response {
  const enc = new TextEncoder();
  let closed = false;
  const rs = new ReadableStream<Uint8Array>({
    start(ctl) {
      const emit = (e: unknown) => { if (!closed) ctl.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); };
      handler(body ?? {}, emit)
        .catch((e) => emit({ type: 'error', error: String((e as Error).message) }))
        .finally(() => { if (!closed) { closed = true; ctl.close(); } });
    },
    cancel() { closed = true; },
  });
  return new Response(rs, { headers: { 'Content-Type': 'text/event-stream' } });
}

async function route(path: string, method: string, body: unknown): Promise<Response> {
  try {
    if (method === 'GET' && path === '/api/scenarios') return json(scenarios());
    if (method === 'GET' && path.startsWith('/api/baselines/')) return json(await baselines(decodeURIComponent(path.slice('/api/baselines/'.length))));
    if (method === 'GET' && path === '/api/studio/samples') return json(studioSamples());
    if (method === 'GET' && path === '/api/gallery') return json(gallery());
    if (method === 'POST' && path === '/api/examples') return json(examples(body));
    if (method === 'POST' && STREAMS[path]) return stream(STREAMS[path], body);
    return json({ error: `no route ${method} ${path}` }, 404);
  } catch (e) { return fail(e); }
}

let ready: Promise<void> | null = null;
/** Loads the saved runs, restores the visitor's key and routes /api/ to this module. Call once, before any fetch. */
export function installLocalApi(): Promise<void> {
  return (ready ??= (async () => {
    const r = await fetch('/enact-data.json');
    if (!r.ok) throw new Error(`could not load saved runs (${r.status})`);
    const bundle = (await r.json()) as { files: Record<string, string> };
    for (const [p, text] of Object.entries(bundle.files)) files.set(ROOT + p, text);
    await loadLocal();
    setWriteHook(saveLocal);
    configureLive(storedKey());
    await loadSavedStudios();
    const real = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return real(input, init);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      let body: unknown;
      try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined; } catch { body = undefined; }
      return route(url.pathname, method, body);
    };
  })());
}
