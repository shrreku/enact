// POSIX path helpers for the server code running in the browser.
export function join(...parts: string[]): string {
  const abs = parts[0]?.startsWith('/');
  const out: string[] = [];
  for (const seg of parts.join('/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop(); else out.push(seg);
  }
  return (abs ? '/' : '') + out.join('/');
}
export const dirname = (p: string) => { const i = p.replace(/\/+$/, '').lastIndexOf('/'); return i <= 0 ? (p.startsWith('/') ? '/' : '.') : p.slice(0, i); };
export const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() ?? '';
export default { join, dirname, basename };
