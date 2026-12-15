// Downloads raster basemap tiles into web/public/tiles/{z}/{x}/{y}.png for the 3D scene ground.
// Usage: node scripts/fetch-tiles.mjs   (skips files that already exist)
// Source: OpenStreetMap standard tiles (256 px). CARTO's basemaps.cartocdn.com now answers every style with an
// "API KEY REQUIRED" placeholder tile, so it cannot be used without a key.
// Attribution to display: © OpenStreetMap contributors
// OSM tile usage policy: small one-off fetch, max 2 connections, identifying User-Agent. Keep AREAS in sync with TILE_SETS in web/src/scene.ts.
import { mkdir, writeFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'public', 'tiles');
const url = (j) => `https://tile.openstreetmap.org/${j.z}/${j.x}/${j.y}.png`;
const UA = 'tile-fetch/1.0 (one-off basemap prefetch for a local demo)';
const AREAS = [
  { name: 'delhi z12', z: 12, lon: [76.74, 77.46], lat: [28.32, 28.98] },
  { name: 'delhi z10', z: 10, lon: [76.3, 78.1], lat: [27.9, 29.4] },
  { name: 'delhi skirt z8', z: 8, lon: [74.4, 80.0], lat: [26.2, 31.0] },
  { name: 'india z6', z: 6, lon: [60, 102], lat: [2, 41] },
  { name: 'india skirt z4', z: 4, lon: [24, 138], lat: [-22, 60] },
];
const MAX = 500;

const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

const jobs = [];
for (const a of AREAS) {
  const x0 = lon2x(a.lon[0], a.z), x1 = lon2x(a.lon[1], a.z);
  const y0 = lat2y(a.lat[1], a.z), y1 = lat2y(a.lat[0], a.z);
  let n = 0;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { jobs.push({ z: a.z, x, y }); n++; }
  console.log(`${a.name}: x ${x0}..${x1} y ${y0}..${y1} → ${n} tiles`);
}
if (jobs.length > MAX) { console.error(`refusing: ${jobs.length} tiles > ${MAX}`); process.exit(1); }

const exists = (p) => access(p).then(() => true, () => false);
let got = 0, skipped = 0, failed = 0;

async function fetchOne(j) {
  const file = join(OUT, String(j.z), String(j.x), `${j.y}.png`);
  if (await exists(file)) { skipped++; return; }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url(j), {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, buf);
      got++;
      return;
    } catch (e) {
      if (attempt === 2) { failed++; console.warn(`fail ${j.z}/${j.x}/${j.y}: ${e.message}`); }
      else await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
}

let next = 0;
await Promise.all(Array.from({ length: 2 }, async () => {
  while (next < jobs.length) await fetchOne(jobs[next++]);
}));
console.log(`${got} downloaded, ${skipped} already present, ${failed} failed, ${jobs.length} total`);
