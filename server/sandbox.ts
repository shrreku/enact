// Model-written programs (evaluate, predict, makeResident) never run in the host's own context.
// On the server each call gets a fresh V8 context with a time limit; the static site swaps this file for a Web Worker
// version (web/src/local/sandbox.ts) that holds no API key and is terminated when it runs over time.
import vm from 'node:vm';
import { sandboxSource, type SandboxProgram } from './sandbox-source';

export type { SandboxProgram };

/**
 * Loads each program in its own scope, then runs a trusted driver over them: `(args, fns) => result`, where fns[i]
 * is the function programs[i] declares under the given name (undefined if it declares none). Args and result cross
 * the boundary as JSON. Throws if a program does not parse or the whole call runs past timeoutMs.
 */
export async function runSandboxed<T>(programs: SandboxProgram[], driver: string, args: unknown, timeoutMs = 20000): Promise<T> {
  const context = vm.createContext({ __argsJson: JSON.stringify(args) });
  const out = new vm.Script(`(function(){ const __args = JSON.parse(__argsJson); ${sandboxSource(programs, driver)} })()`).runInContext(context, { timeout: timeoutMs });
  return JSON.parse(out as string) as T;
}
