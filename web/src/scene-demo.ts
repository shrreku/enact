import { createCityScene, type BeaconState, type CityScene, type SceneBeacon, type SceneWard, type WardValue } from './scene';

type Ring = [number, number][];
interface Feature { properties: Record<string, unknown> | null; geometry: { type: string; coordinates: unknown } | null }
interface Dataset { label: string; wards: SceneWard[]; boundary: Ring; beacons: SceneBeacon[]; rivers?: Ring[] }

const outerRings = (g: Feature['geometry']): Ring[] =>
  !g ? []
    : g.type === 'Polygon'
      ? [(g.coordinates as Ring[])[0]]
      : g.type === 'MultiPolygon'
        ? (g.coordinates as Ring[][]).map((p) => p[0])
        : [];

const PALETTE = ['#ff4d5e', '#ffa62b', '#38bdf8', '#34d399'];
const mix = (a: string, b: string, t: number) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');
const pick = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)];
const centroid = (r: Ring): [number, number] => {
  let lon = 0, lat = 0;
  for (const p of r) { lon += p[0]; lat += p[1]; }
  return [lon / r.length, lat / r.length];
};
const biggest = (rings: Ring[]): Ring => rings.reduce((a, b) => (b.length > a.length ? b : a), rings[0]);
const wardCentre = (w: SceneWard): [number, number] => centroid(biggest(w.rings));

const makeBeacons = (wards: SceneWard[], n: number): SceneBeacon[] => {
  const out: SceneBeacon[] = [];
  const usable = wards.filter((w) => w.rings.length && w.rings[0].length > 2);
  if (!usable.length) return out;
  for (let i = 0; i < n; i++) {
    const w = usable[Math.floor((i / n) * usable.length)];
    const [lon, lat] = wardCentre(w);
    out.push({ id: `b${i}`, lon, lat, label: `Resident ${i} · ${w.name}` });
  }
  return out;
};

async function loadDelhi(): Promise<Dataset> {
  const [wj, bj] = await Promise.all([
    fetch('/data/Delhi_Wards.geojson').then((r) => r.json()),
    fetch('/data/Delhi_Boundary.geojson').then((r) => r.json()),
  ]);
  const wards: SceneWard[] = (wj.features as Feature[]).map((f, i) => ({
    id: String(f.properties?.Ward_No ?? i),
    name: String(f.properties?.Ward_Name ?? ''),
    district: '',
    rings: outerRings(f.geometry),
  }));
  const bRings = (bj.features as Feature[]).flatMap((f) => outerRings(f.geometry));
  const boundary = bRings.sort((a, b) => b.length - a.length)[0] ?? [];
  return { label: 'Delhi wards', wards, boundary, beacons: makeBeacons(wards, 120) };
}

/** Real India states if the file exists; null otherwise (missing file, HTML fallback, bad JSON). */
async function loadIndia(): Promise<Dataset | null> {
  try {
    const r = await fetch('/data/india_states.geojson');
    if (!r.ok) return null;
    const j = JSON.parse(await r.text()) as { features?: Feature[] };
    if (!Array.isArray(j.features) || !j.features.length) return null;
    const wards: SceneWard[] = j.features.map((f, i) => {
      const p = f.properties ?? {};
      const name = String(p.ST_NM ?? p.st_nm ?? p.NAME_1 ?? p.name ?? p.NAME ?? p.STATE ?? p.state ?? `State ${i}`);
      return { id: String(p.id ?? p.ST_CODE ?? p.state_code ?? name), name, district: '', rings: outerRings(f.geometry) };
    }).filter((w) => w.rings.length);
    if (!wards.length) return null;
    return { label: `India · ${wards.length} states (real file)`, wards, boundary: [], beacons: makeBeacons(wards, 200) };
  } catch {
    return null;
  }
}

/** Delhi blown up ×50 around its centre (~25° wide) to prove the projection auto-fits. */
function fakeWide(d: Dataset): Dataset {
  const [c0, c1] = centroid(d.boundary.length ? d.boundary : wardCentreList(d.wards));
  const sc = (p: [number, number]): [number, number] => [c0 + (p[0] - c0) * 50, c1 + (p[1] - c1) * 50];
  const wards = d.wards.map((w) => ({ ...w, rings: w.rings.map((r) => r.map(sc)) }));
  const yamuna: Ring = [[77.215, 28.86], [77.245, 28.7], [77.262, 28.62], [77.305, 28.55], [77.33, 28.51]];
  return {
    label: 'Delhi ×50 (fake 25°-wide bbox)',
    wards,
    boundary: d.boundary.map(sc),
    beacons: d.beacons.map((b) => { const [lon, lat] = sc([b.lon, b.lat]); return { ...b, lon, lat }; }),
    rivers: [yamuna.map(sc), ([[76.9, 28.8], [77.0, 28.68], [77.1, 28.6], [77.2, 28.45]] as Ring).map(sc)],
  };
}
const wardCentreList = (wards: SceneWard[]): Ring => wards.filter((w) => w.rings.length).map(wardCentre);

async function main() {
  const stage = document.getElementById('stage') as HTMLElement;
  const tip = document.getElementById('tip') as HTMLElement;
  const log = document.getElementById('log') as HTMLElement;
  const panel = document.getElementById('panel') as HTMLElement;
  const say = (m: string) => { log.textContent = m; };

  const delhi = await loadDelhi();
  let ds: Dataset = delhi;
  let scene!: CityScene;
  let wide = false;
  let auto = true;
  let outlined: string | null = null;

  /** ids of the n wards nearest to ward w (a fake "district") */
  const neighbours = (w: SceneWard, n: number): string[] => {
    const [x, y] = wardCentre(w);
    return ds.wards
      .filter((o) => o.rings.length)
      .map((o) => { const [a, b] = wardCentre(o); return { id: o.id, d: Math.hypot(a - x, b - y) }; })
      .sort((a, b) => a.d - b.d)
      .slice(0, n)
      .map((o) => o.id);
  };
  const district = () => neighbours(pick(ds.wards.filter((w) => w.rings.length)), Math.max(1, Math.min(14, Math.round(ds.wards.length / 20))));

  const randWards = () => {
    const v: Record<string, WardValue> = {};
    // light theme values the app uses: neutral #eef1f6 near-flat, affected wards mix toward red or green and rise
    for (const w of ds.wards) {
      if (Math.random() < 0.55) { v[w.id] = { height: 0.02, color: '#eef1f6' }; continue; }
      const h = 0.08 + 0.92 * Math.pow(Math.random(), 2.2);
      v[w.id] = { height: h, color: mix('#eef1f6', Math.random() < 0.6 ? '#ff4d5e' : '#2fbf8a', 0.35 + 0.65 * Math.sqrt(h)) };
    }
    scene.setWardValues(v, 1200);
  };
  const randBeacons = () => {
    const s: Record<string, BeaconState> = {};
    for (const b of ds.beacons) if (Math.random() < 0.8) {
      s[b.id] = { color: pick(PALETTE), intensity: Math.random(), pulse: Math.random() < 0.25, ring: Math.random() < 0.15 ? '#7c3aed' : null };
    }
    scene.setBeaconStates(s, 700);
  };
  const randArcs = () => {
    if (ds.beacons.length < 2) return;
    scene.setArcs(Array.from({ length: 14 }, () => {
      const a = pick(ds.beacons), b = pick(ds.beacons);
      return { from: [a.lon, a.lat] as [number, number], to: [b.lon, b.lat] as [number, number], color: pick(PALETTE) };
    }));
  };

  // ---- crowd: n random points inside the wards (rejection-sampled in the data bbox)
  const inRing = (lon: number, lat: number, r: Ring): boolean => {
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if (r[i][1] > lat !== r[j][1] > lat && lon < ((r[j][0] - r[i][0]) * (lat - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
    }
    return inside;
  };
  const CROWD_PAL = ['#94a0b4', '#94a0b4', '#94a0b4', '#ff4d5e', '#ffa62b', '#38bdf8', '#34d399'];
  let crowdN = 0;
  const crowd = (n: number) => {
    const boxes = ds.wards.filter((w) => w.rings.length).map((w) => {
      let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
      for (const r of w.rings) for (const p of r) { a = Math.min(a, p[0]); b = Math.min(b, p[1]); c = Math.max(c, p[0]); d = Math.max(d, p[1]); }
      return { w, a, b, c, d, area: (c - a) * (d - b) };
    });
    const total = boxes.reduce((s, x) => s + x.area, 0);
    const pts: { lon: number; lat: number }[] = [];
    let guard = 0;
    while (pts.length < n && guard++ < n * 40) {
      let r = Math.random() * total, k = 0;
      while (k < boxes.length - 1 && (r -= boxes[k].area) > 0) k++;
      const x = boxes[k];
      const lon = x.a + Math.random() * (x.c - x.a), lat = x.b + Math.random() * (x.d - x.b);
      if (x.w.rings.some((ring) => inRing(lon, lat, ring))) pts.push({ lon, lat });
    }
    const t0 = performance.now();
    scene.setCrowd(pts);
    crowdN = pts.length;
    const ms = performance.now() - t0;
    scene.setCrowdColors(pts.map(() => pick(CROWD_PAL)), 900);
    say(`crowd ${pts.length} · setCrowd ${ms.toFixed(1)} ms`);
  };

  // ---- project() test: a DOM dot pinned to a beacon while orbiting
  const pin = document.createElement('div');
  pin.style.cssText = 'position:absolute;left:0;top:0;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;border:2px solid #fff;background:#ff2bd6;pointer-events:none;display:none;will-change:transform';
  const pinLabel = document.createElement('div');
  pinLabel.style.cssText = 'position:absolute;left:14px;top:-8px;white-space:nowrap;background:rgba(6,10,20,.9);border:1px solid #2b4a80;border-radius:4px;padding:2px 6px';
  pin.appendChild(pinLabel);
  let unpin: (() => void) | null = null;
  const togglePin = () => {
    if (unpin) { unpin(); unpin = null; pin.style.display = 'none'; return; }
    if (!ds.beacons.length) return;
    const b = pick(ds.beacons);
    scene.setSelected(b.id);
    pinLabel.textContent = `project() → ${b.label}`;
    stage.appendChild(pin);
    unpin = scene.onFrame(() => {
      const p = scene.project(b.lon, b.lat);
      pin.style.display = p.visible ? 'block' : 'none';
      pin.style.transform = `translate(${p.x}px, ${p.y}px)`;
      (window as unknown as { pinPos: unknown }).pinPos = p;
    });
  };

  const build = (next: Dataset) => {
    unpin?.(); unpin = null; pin.style.display = 'none'; crowdN = 0;
    scene?.dispose();
    ds = next;
    outlined = null;
    scene = createCityScene(stage, { wards: ds.wards, boundary: ds.boundary, beacons: ds.beacons, rivers: ds.rivers });
    (window as unknown as { scene: unknown }).scene = scene;
    scene.setAutoRotate(auto);
    scene.onPickBeacon((id) => { scene.setSelected(id); if (id) say(`pick beacon: ${id}`); });
    scene.onPickWard((id) => {
      if (!id) { scene.setWardOutline(null); outlined = null; say('pick ward: none'); return; }
      outlined = id;
      scene.setWardOutline([id], '#ffffff');
      scene.pulseWards([id], '#7df9ff', 1400);
      say(`pick ward: ${id} ${ds.wards.find((w) => w.id === id)?.name ?? ''}`);
    });
    scene.onHoverBeacon((id, s) => {
      if (id && s) {
        tip.style.display = 'block';
        tip.style.left = `${s.x}px`;
        tip.style.top = `${s.y}px`;
        tip.textContent = ds.beacons.find((b) => b.id === id)?.label ?? id;
      } else tip.style.display = 'none';
    });
    randWards();
    randBeacons();
    randArcs();
    scene.setSmog(0.2);
    say(`${ds.label} · ${ds.wards.length} regions · ${ds.beacons.length} beacons`);
  };

  const actions: [string, () => void | Promise<void>][] = [
    ['wards', randWards],
    ['wards clear', () => scene.setWardValues({})],
    ['beacons', randBeacons],
    ['beacons clear', () => scene.setBeaconStates({})],
    ['smog 0', () => scene.setSmog(0)],
    ['smog .5', () => scene.setSmog(0.5)],
    ['smog 1', () => scene.setSmog(1)],
    ['arcs', randArcs],
    ['arcs clear', () => scene.setArcs([])],
    ['pulse district', () => scene.pulseWards(district(), pick(['#7df9ff', '#ffe066', '#ff5cf0']), 2200)],
    ['pulse ×3 overlap', () => {
      const d = district();
      scene.pulseWards(d, '#7df9ff', 2600);
      setTimeout(() => scene.pulseWards(d.slice(0, Math.ceil(d.length / 2)), '#ff5cf0', 2000), 500);
      setTimeout(() => scene.pulseWards(district(), '#ffe066', 2000), 900);
    }],
    ['pulse all', () => scene.pulseWards(ds.wards.map((w) => w.id), '#7df9ff', 3000)],
    ['outline district', () => { const d = district(); outlined = d[0]; scene.setWardOutline(d, pick(['#ffffff', '#ffe066', '#7df9ff'])); }],
    ['outline clear', () => { outlined = null; scene.setWardOutline(null); }],
    ['focus random', () => { if (!ds.beacons.length) return; const b = pick(ds.beacons); scene.setSelected(b.id); scene.focus(b.lon, b.lat); }],
    ['reset cam', () => scene.resetCamera()],
    ['auto-rotate', () => { auto = !auto; scene.setAutoRotate(auto); }],
    ['deselect', () => scene.setSelected(null)],
    ['crowd 2400', () => crowd(2400)],
    ['crowd 3000', () => crowd(3000)],
    ['crowd 6000', () => crowd(6000)],
    ['crowd recolour', () => scene.setCrowdColors(Array.from({ length: crowdN }, () => pick(CROWD_PAL)), 900)],
    ['crowd one law', () => { const c = pick(CROWD_PAL.slice(2)); scene.setCrowdColors(Array.from({ length: crowdN }, () => (Math.random() < 0.3 ? c : '#94a0b4')), 900); }],
    ['crowd grey', () => scene.setCrowdColors([], 900)],
    ['crowd clear', () => { crowdN = 0; scene.setCrowd([]); }],
    ['pin dot (project)', togglePin],
    ['swap Delhi ⇄ India scale', async () => {
      wide = !wide;
      if (!wide) { build(delhi); return; }
      const india = await loadIndia();
      build(india ?? fakeWide(delhi));
    }],
  ];
  for (const [label, fn] of actions) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => { void fn(); };
    panel.appendChild(b);
  }

  // fps meter
  const fpsEl = document.getElementById('fps') as HTMLElement | null;
  let frames = 0, lastT = performance.now();
  const tick = () => {
    frames++;
    const t = performance.now();
    if (t - lastT >= 1000) {
      if (fpsEl) fpsEl.textContent = `${Math.round((frames * 1000) / (t - lastT))} fps`;
      (window as unknown as { fps: number }).fps = (frames * 1000) / (t - lastT);
      frames = 0; lastT = t;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  build(delhi);
  void outlined;
}

main().catch((e) => { console.error(e); document.body.append(String(e)); });
