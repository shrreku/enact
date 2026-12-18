// Browser stand-in for server/sandbox.ts. Model-written code runs in a throwaway Web Worker: it has no access to the
// page, the visitor's API key or this module's state, and it is terminated if it runs past its time limit.
import { sandboxSource, type SandboxProgram } from '../../../server/sandbox-source';

export type { SandboxProgram };

const WORKER = `self.onmessage = (m) => {
  try { const f = new Function('__args', m.data.src); self.postMessage({ ok: true, json: f(m.data.args) }); }
  catch (e) { self.postMessage({ ok: false, error: String((e && e.message) || e) }); }
};`;
let url: string | null = null;

export async function runSandboxed<T>(programs: SandboxProgram[], driver: string, args: unknown, timeoutMs = 20000): Promise<T> {
  url ??= URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' }));
  const w = new Worker(url);
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`the program ran past ${timeoutMs / 1000}s and was stopped`)), timeoutMs);
      w.onmessage = (m: MessageEvent<{ ok: boolean; json?: string; error?: string }>) => {
        clearTimeout(t);
        if (m.data.ok) resolve(JSON.parse(m.data.json!) as T); else reject(new Error(m.data.error));
      };
      w.onerror = (e) => { clearTimeout(t); e.preventDefault(); reject(new Error(e.message || 'the program failed to load')); };
      w.postMessage({ src: sandboxSource(programs, driver), args });
    });
  } finally { w.terminate(); }
}
