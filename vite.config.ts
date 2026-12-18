import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

const api = process.env.API_PORT ?? '8787';
// VITE_STATIC=1 builds the site with no server: the API runs in the browser (web/src/local) over the saved runs.
const STATIC = process.env.VITE_STATIC === '1';
const here = path.dirname(new URL(import.meta.url).pathname);
const local = (f: string) => path.join(here, 'web/src/local', f);

/** Every saved run, policy text and studio scenario, as one JSON file the static site loads at start. */
function dataBundle(): string {
  const root = path.join(here, 'data');
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(json|md)$/.test(e.name)) files[path.relative(here, p)] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(root);
  return JSON.stringify({ files });
}

function staticApi(): Plugin {
  return {
    name: 'enact-static-api',
    enforce: 'pre',
    resolveId(source, importer) {
      // Model-written code: a Web Worker sandbox in place of node:vm.
      if (source === './sandbox' && importer && importer.includes(`${path.sep}server${path.sep}`)) return local('sandbox.ts');
      return null;
    },
    configureServer(server) {
      server.middlewares.use('/enact-data.json', (_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(dataBundle()); });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'enact-data.json', source: dataBundle() });
    },
  };
}

/** Link previews need absolute URLs: SITE_URL, else the Vercel production domain, else the page's own origin. */
const SITE_URL = (process.env.SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/$/, '');
const siteUrl = (): Plugin => ({ name: 'enact-site-url', transformIndexHtml: (html) => html.replaceAll('%SITE_URL%', SITE_URL) });

export default defineConfig({
  root: 'web',
  plugins: STATIC ? [staticApi(), siteUrl()] : [siteUrl()],
  resolve: STATIC ? {
    alias: [
      { find: /^node:fs$/, replacement: local('shims/fs.ts') },
      { find: /^node:path$/, replacement: local('shims/path.ts') },
      { find: /^node:crypto$/, replacement: local('shims/crypto.ts') },
      { find: /^node:url$/, replacement: local('shims/url.ts') },
    ],
  } : undefined,
  define: { 'import.meta.env.VITE_STATIC': JSON.stringify(STATIC ? '1' : '') },
  server: { port: Number(process.env.WEB_PORT ?? 5175), host: '127.0.0.1', proxy: STATIC ? undefined : { '/api': { target: `http://127.0.0.1:${api}`, changeOrigin: true } } },
  // The same headers vercel.json sets, so `npm run preview:static` behaves like the deployed site.
  preview: STATIC ? { headers: Object.fromEntries((JSON.parse(fs.readFileSync(path.join(here, 'vercel.json'), 'utf8')).headers[0].headers as { key: string; value: string }[]).map((h) => [h.key, h.value])) } : undefined,
  build: { outDir: '../dist', emptyOutDir: true },
});
