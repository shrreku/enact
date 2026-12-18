// The server code's data folder, held in memory in the static site. It starts from the saved-run bundle the build
// writes (enact-data.json); anything the visitor's own live runs save is also kept in IndexedDB, on their device only.
export const files = new Map<string, string>();
let onWrite: ((p: string, text: string) => void) | null = null;
export const setWriteHook = (f: (p: string, text: string) => void) => { onWrite = f; };

const norm = (p: string) => p.replace(/\/+$/, '');
const enoent = (p: string) => Object.assign(new Error(`ENOENT: no such file, '${p}'`), { code: 'ENOENT' });

export function existsSync(p: string): boolean {
  const k = norm(p);
  if (files.has(k)) return true;
  for (const f of files.keys()) if (f.startsWith(k + '/')) return true;
  return false;
}
export function readFileSync(p: string, _enc?: unknown): string {
  const t = files.get(norm(p));
  if (t === undefined) throw enoent(p);
  return t;
}
export function writeFileSync(p: string, text: string): void {
  files.set(norm(p), String(text));
  onWrite?.(norm(p), String(text));
}
export function appendFileSync(p: string, text: string): void {
  if (p.endsWith('usage.jsonl')) return; // spend log is a server concern
  writeFileSync(p, (files.get(norm(p)) ?? '') + text);
}
export function readdirSync(p: string): string[] {
  const k = norm(p) + '/';
  const out = new Set<string>();
  for (const f of files.keys()) if (f.startsWith(k)) out.add(f.slice(k.length).split('/')[0]);
  if (!out.size && !existsSync(p)) throw enoent(p);
  return [...out].sort();
}
export function mkdirSync(): void { /* folders exist implicitly */ }
export function statSync(p: string) {
  if (!existsSync(p)) throw enoent(p);
  return { isFile: () => files.has(norm(p)), isDirectory: () => !files.has(norm(p)), mtimeMs: 0, size: files.get(norm(p))?.length ?? 0 };
}
export default { existsSync, readFileSync, writeFileSync, appendFileSync, readdirSync, mkdirSync, statSync };
