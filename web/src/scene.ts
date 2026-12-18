import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

export interface SceneWard { id: string; name: string; district: string; rings: [number, number][][] } // outer rings, [lon,lat]
export interface SceneBeacon { id: string; lon: number; lat: number; label: string }
export interface BeaconState { color: string; intensity: number /*0..1 → size+glow*/; pulse?: boolean; ring?: string | null /* extra halo ring color, used to flag "older model got this resident wrong" */ }
export interface WardValue { height: number /*0..1*/; color: string }
export interface CityScene {
  setWardValues(values: Record<string, WardValue>, animateMs?: number): void; // tween extrusion height + color; wards not listed go to neutral base
  setBeaconStates(states: Record<string, BeaconState>, animateMs?: number): void; // beacons not listed go dim neutral
  setSmog(level: number, animateMs?: number): void; // 0 clear .. 1 severe Delhi winter smog
  setArcs(arcs: { from: [number, number]; to: [number, number]; color: string }[]): void; // glowing animated commute/trade arcs, [] clears
  setSelected(beaconId: string | null): void; // highlight + vertical light beam
  focus(lon: number, lat: number, opts?: { distance?: number; ms?: number }): void; // smooth camera fly
  resetCamera(ms?: number): void;
  /** Shift the picture's centre right by px/2 so a side panel of width px does not cover it; eased. */
  /** Shift the picture by (dx, dy) screen pixels, eased, so the map centres in the space floating panels leave free. */
  setInset?(dx: number, dy?: number): void;
  setAutoRotate(on: boolean): void;
  onPickBeacon(cb: (id: string | null) => void): void; // click
  onHoverBeacon(cb: (id: string | null, screen: { x: number; y: number } | null) => void): void;
  onPickWard(cb: (wardId: string | null) => void): void; // click on ward when no beacon hit
  pulseWards(wardIds: string[], color: string, ms?: number): void; // travelling glow + scanning outline over these wards ("AI worker is processing this district"); overlapping calls blend
  /** Brief expanding ring ping on the map at a resident's coordinates (used while code executes across the crowd). */
  pulsePoint?(lon: number, lat: number, color: string, ms?: number): void;
  setWardOutline(wardIds: string[] | null, color?: string): void; // persistent thick highlight outline (selected district); replaces previous, null clears
  /** A dense, non-interactive crowd of tiny people standing on the ward tops. Replaces any previous crowd (colours reset to dim neutral). One InstancedMesh. */
  setCrowd(points: { lon: number; lat: number }[]): void;
  /** One CSS colour per crowd point, same order as setCrowd. Tweens from the current colours over animateMs (default 600). Missing entries go dim neutral. */
  setCrowdColors(colors: string[], animateMs?: number): void;
  /** Screen-space pixel position (relative to the container's top-left) of the current ward-top at lon/lat plus `lift` world units (default 2.5). `visible` is false when behind the camera or outside the viewport. */
  project(lon: number, lat: number, lift?: number): { x: number; y: number; visible: boolean };
  /** Called once per rendered frame, after the camera/controls update. Returns an unsubscribe function. */
  onFrame(cb: () => void): () => void;
  dispose(): void;
}

// ---------------------------------------------------------------- constants
const WORLD_SPAN = 100; // the data bbox is auto-fitted so its longest side spans this many world units

const BASE_H = 0.12;
const MAX_H = 14;
const NEUTRAL_WARD = '#eef1f6';
const NEUTRAL_BEACON = '#6b7a94';
const NEUTRAL_BEACON_INTENSITY = 0.12;
const NEUTRAL_CROWD = '#94a0b4';
const CROWD_SCALE = 0.38; // figure is ~2 units tall before scaling

const CLEAR_BG = new THREE.Color('#efe7da'); // warm hazy horizon; fog fades the far ground into it
const SMOG_BG = new THREE.Color('#b5a48c');
const SKY_TOP = '#86b8e6';
const LAND = '#f2efe9';
const INK = '#16203a';
const SUN_DIR = new THREE.Vector3(0.74, 0.56, 0.36).normalize(); // from the right of the home view, so shadows fall across the map toward the left
const HOME_POS = new THREE.Vector3(-38, 68, 100);
const HOME_TARGET = new THREE.Vector3(0, 0, 2);

/** Pre-fetched basemap tiles (scripts/fetch-tiles.mjs → web/public/tiles). Finest level first. © OpenStreetMap contributors */
const TILE_SETS: { z: number; lon: [number, number]; lat: [number, number] }[][] = [
  [
    { z: 12, lon: [76.74, 77.46], lat: [28.32, 28.98] },
    { z: 10, lon: [76.3, 78.1], lat: [27.9, 29.4] },
    { z: 8, lon: [74.4, 80.0], lat: [26.2, 31.0] },
  ],
  [
    { z: 6, lon: [60, 102], lat: [2, 41] },
    { z: 4, lon: [24, 138], lat: [-22, 60] },
  ],
];
/** Web Mercator y expressed in degrees (±180 at ±85.05°), so x = lon and z = -mercDeg(lat) share one scale. */
const mercDeg = (lat: number) => {
  const c = Math.max(-85.05, Math.min(85.05, lat));
  return (Math.log(Math.tan(Math.PI / 4 + (c * Math.PI) / 360)) * 180) / Math.PI;
};
const unMercDeg = (m: number) => ((2 * Math.atan(Math.exp((m * Math.PI) / 180)) - Math.PI / 2) * 180) / Math.PI;
const tileX = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const tileY = (lat: number, z: number) => Math.floor(((180 - mercDeg(lat)) / 360) * 2 ** z);

const YAMUNA: [number, number][] = [
  [77.215, 28.86], [77.232, 28.75], [77.245, 28.7], [77.252, 28.66],
  [77.262, 28.62], [77.285, 28.585], [77.305, 28.55], [77.33, 28.51],
];

interface Projection { lon0: number; m0: number; k: number; bbox: [number, number, number, number]; lonSpan: number }

/** Web Mercator projection fitted to the bbox of the data (wards + boundary, falling back to beacons, then Delhi). */
function fitProjection(data: { wards: SceneWard[]; boundary: [number, number][]; beacons: SceneBeacon[] }): Projection {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (lon: number, lat: number) => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (lon < minX) minX = lon;
    if (lon > maxX) maxX = lon;
    if (lat < minY) minY = lat;
    if (lat > maxY) maxY = lat;
  };
  for (const w of data.wards) for (const r of w.rings) for (const p of r) add(p[0], p[1]);
  for (const p of data.boundary) add(p[0], p[1]);
  if (minX === Infinity) for (const b of data.beacons) add(b.lon, b.lat);
  if (minX === Infinity) { minX = 76.84; maxX = 77.35; minY = 28.4; maxY = 28.88; }
  const lon0 = (minX + maxX) / 2, m0 = (mercDeg(minY) + mercDeg(maxY)) / 2;
  const span = Math.max(maxX - minX, mercDeg(maxY) - mercDeg(minY), 1e-6);
  return { lon0, m0, k: WORLD_SPAN / span, bbox: [minX, minY, maxX, maxY], lonSpan: maxX - minX };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

// ---------------------------------------------------------------- textures
function canvasTexture(size: number, draw: (g: CanvasRenderingContext2D, s: number) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  draw(g, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function glowTexture(): THREE.CanvasTexture {
  return canvasTexture(128, (g, s) => {
    const r = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    r.addColorStop(0, 'rgba(255,255,255,1)');
    r.addColorStop(0.18, 'rgba(255,255,255,0.55)');
    r.addColorStop(0.45, 'rgba(255,255,255,0.14)');
    r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r;
    g.fillRect(0, 0, s, s);
  });
}

function ringTexture(): THREE.CanvasTexture {
  return canvasTexture(256, (g, s) => {
    g.strokeStyle = 'rgba(255,255,255,0.25)';
    g.lineWidth = 22;
    g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 16, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = '#fff';
    g.lineWidth = 8;
    g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 16, 0, Math.PI * 2); g.stroke();
  });
}

function haloTexture(): THREE.CanvasTexture {
  // distinct: dashed outer ring + thin inner ring
  return canvasTexture(256, (g, s) => {
    const c = s / 2;
    g.strokeStyle = 'rgba(255,255,255,0.3)';
    g.lineWidth = 26;
    g.setLineDash([]);
    g.beginPath(); g.arc(c, c, c - 20, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = '#fff';
    g.lineWidth = 12;
    const circ = 2 * Math.PI * (c - 20);
    g.setLineDash([circ / 16, circ / 16]);
    g.beginPath(); g.arc(c, c, c - 20, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    g.lineWidth = 4;
    g.beginPath(); g.arc(c, c, c - 48, 0, Math.PI * 2); g.stroke();
  });
}

function noiseTexture(): THREE.CanvasTexture {
  const t = canvasTexture(256, (g, s) => {
    g.clearRect(0, 0, s, s);
    for (let i = 0; i < 90; i++) {
      const x = Math.random() * s, y = Math.random() * s, r = 18 + Math.random() * 55;
      const a = 0.05 + Math.random() * 0.12;
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) { // tileable
        const cx = x + ox * s, cy = y + oy * s;
        if (cx + r < 0 || cx - r > s || cy + r < 0 || cy - r > s) continue;
        const gr = g.createRadialGradient(cx, cy, 0, cx, cy, r);
        gr.addColorStop(0, `rgba(255,255,255,${a})`);
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = gr;
        g.fillRect(cx - r, cy - r, r * 2, r * 2);
      }
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

// ---------------------------------------------------------------- geometry helpers
function cleanRing(ring: [number, number][], minDist: number, px: (lon: number) => number, pz: (lat: number) => number): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  for (const p of ring) {
    const x = px(p[0]), y = -pz(p[1]); // shape y = north
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const last = pts[pts.length - 1];
    if (last && Math.hypot(last.x - x, last.y - y) < minDist) continue;
    pts.push(new THREE.Vector2(x, y));
  }
  if (pts.length > 1) {
    const a = pts[0], b = pts[pts.length - 1];
    if (Math.hypot(a.x - b.x, a.y - b.y) < minDist) pts.pop();
  }
  return pts;
}

function pointInRing(lon: number, lat: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

interface WardRec {
  id: string;
  mesh: THREE.Mesh;
  mat: THREE.MeshLambertMaterial;
  lineMat: THREE.LineBasicMaterial;
  rings: [number, number][][];
  bbox: [number, number, number, number];
  linePts: number[]; fatGeo: LineSegmentsGeometry | null;
  hl: LineSegments2 | null; hlMat: LineMaterial | null; outline: THREE.Color | null;
  scan: LineSegments2 | null; scanMat: LineMaterial | null;
  pulses: { col: THREE.Color; t0: number; dur: number }[]; phase: number;
  h: number; fromH: number; toH: number;
  col: THREE.Color; fromCol: THREE.Color; toCol: THREE.Color;
  t0: number; dur: number; active: boolean;
}

interface BeaconRec {
  id: string;
  x: number; z: number; ward: number;
  group: THREE.Group;
  core: THREE.Mesh; coreMat: THREE.MeshLambertMaterial;
  glow: THREE.Sprite; glowMat: THREE.SpriteMaterial;
  pulseSprite: THREE.Sprite; pulseMat: THREE.SpriteMaterial;
  halo: THREE.Sprite; haloMat: THREE.SpriteMaterial;
  col: THREE.Color; fromCol: THREE.Color; toCol: THREE.Color;
  inten: number; fromI: number; toI: number;
  t0: number; dur: number; active: boolean;
  pulse: boolean; ringCol: THREE.Color | null; haloOp: number;
  phase: number; radius: number;
}

// ---------------------------------------------------------------- main
export function createCityScene(
  container: HTMLElement,
  data: { wards: SceneWard[]; boundary: [number, number][]; beacons: SceneBeacon[]; rivers?: [number, number][][] },
): CityScene {
  let disposed = false;
  const now = () => performance.now();

  // ---- projection auto-fitted to the data (Delhi ≈ 0.5° or India ≈ 30° both span ~100 world units)
  const proj = fitProjection(data);
  const px = (lon: number) => (lon - proj.lon0) * proj.k;
  const pz = (lat: number) => -(mercDeg(lat) - proj.m0) * proj.k;
  const unLon = (x: number) => x / proj.k + proj.lon0;
  const unLat = (z: number) => unMercDeg(-z / proj.k + proj.m0);

  // ---- renderer / scene / camera
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.toneMapping = THREE.NoToneMapping; // daylight map: keep basemap colours exact
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // re-rendered only while wards move
  renderer.shadowMap.needsUpdate = true;
  const canvas = renderer.domElement;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.outline = 'none';
  canvas.style.touchAction = 'none';
  container.appendChild(canvas);

  const scene = new THREE.Scene();
  const fog = new THREE.Fog(CLEAR_BG.getHex(), 190, 900);
  scene.fog = fog;
  const bg = CLEAR_BG.clone();
  scene.background = bg;

  const camera = new THREE.PerspectiveCamera(38, 1, 2, 7000);
  camera.position.copy(HOME_POS);

  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(HOME_TARGET);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI / 2 - 0.12;
  controls.minDistance = 10;
  controls.maxDistance = 320;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.35;
  controls.zoomSpeed = 0.8;
  controls.update();

  // ---- lights
  const hemi = new THREE.HemisphereLight(0xf4f8ff, 0xcfc6b8, 1.9);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0dc, 2.1); // warm low sun
  sun.position.copy(SUN_DIR).multiplyScalar(160);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const shCam = sun.shadow.camera;
  shCam.left = -85; shCam.right = 85; shCam.top = 85; shCam.bottom = -85; shCam.near = 10; shCam.far = 420;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.25;
  scene.add(sun, sun.target);
  const rim = new THREE.DirectionalLight(0xcfe0ff, 0.5);
  rim.position.set(-70, 30, -60);
  scene.add(rim);

  // ---- post
  const composer = new EffectComposer(
    renderer,
    new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }),
  );
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new OutputPass());

  // ---- shared textures
  const texGlow = glowTexture();
  const texRing = ringTexture();
  const texHalo = haloTexture();
  const texNoise = noiseTexture();

  // ---- sky dome (follows the camera), ground, real basemap tiles, shadow catcher
  const skyUniforms = {
    uTop: { value: new THREE.Color(SKY_TOP) }, uHorizon: { value: bg },
    uSunDir: { value: SUN_DIR.clone().normalize() }, uSunCol: { value: new THREE.Color('#fff2d6') },
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(2600, 32, 16),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms, side: THREE.BackSide, depthWrite: false, depthTest: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uSunDir; uniform vec3 uSunCol; varying vec3 vDir;
        void main(){
          vec3 d = normalize(vDir);
          float t = pow(clamp(d.y, 0.0, 1.0), 0.5);
          vec3 c = mix(uHorizon, uTop, t);
          c += uSunCol * pow(max(dot(d, uSunDir), 0.0), 6.0) * 0.2 * (1.0 - t);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  sky.renderOrder = -50;
  sky.frustumCulled = false;
  sky.raycast = () => {};
  scene.add(sky);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: LAND, depthWrite: false }),
  );
  ground.renderOrder = -40;
  ground.raycast = () => {};
  scene.add(ground);

  // tiles: Web Mercator squares on y=0, coarse levels first, drawn without depth so nothing z-fights
  const tileGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const tileLoader = new THREE.TextureLoader();
  const hits = (a: { lon: [number, number]; lat: [number, number] }) =>
    a.lon[0] < proj.bbox[2] && a.lon[1] > proj.bbox[0] && a.lat[0] < proj.bbox[3] && a.lat[1] > proj.bbox[1];
  const tileSet = (proj.lonSpan < 3 ? [TILE_SETS[0], TILE_SETS[1]] : [TILE_SETS[1]]).find((set) => hits(set[0])) ?? [];
  const tileExtent = (lv: { z: number; lon: [number, number]; lat: [number, number] }) => {
    const n = 2 ** lv.z;
    const x0 = tileX(lv.lon[0], lv.z), x1 = tileX(lv.lon[1], lv.z), y0 = tileY(lv.lat[1], lv.z), y1 = tileY(lv.lat[0], lv.z);
    return { n, x0, x1, y0, y1, w: (x0 / n) * 360 - 180, e: ((x1 + 1) / n) * 360 - 180, north: 180 - (y0 * 360) / n, south: 180 - ((y1 + 1) * 360) / n };
  };
  tileSet.forEach((lv, li) => {
    const ex = tileExtent(lv);
    const finer = li > 0 ? tileExtent(tileSet[li - 1]) : null;
    const d = 360 / ex.n, size = d * proj.k, eps = 1e-9;
    for (let x = ex.x0; x <= ex.x1; x++) for (let y = ex.y0; y <= ex.y1; y++) {
      const w = x * d - 180, north = 180 - y * d;
      if (finer && w >= finer.w - eps && w + d <= finer.e + eps && north <= finer.north + eps && north - d >= finer.south - eps) continue; // hidden under the finer level
      const tex = tileLoader.load(`/tiles/${lv.z}/${x}/${y}.png`, (t) => {
        if (disposed) { t.dispose(); return; }
        const mesh = new THREE.Mesh(tileGeo, new THREE.MeshBasicMaterial({ map: t, depthWrite: false }));
        mesh.scale.set(size, 1, size);
        mesh.position.set((w + d / 2 - proj.lon0) * proj.k, 0, -(north - d / 2 - proj.m0) * proj.k);
        mesh.renderOrder = -30 - li;
        mesh.raycast = () => {};
        scene.add(mesh);
      }, undefined, () => { /* missing tile: the plain ground shows instead */ });
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = maxAniso;
    }
  });

  const shadowMat = new THREE.ShadowMaterial({ color: 0x1f2a44, opacity: 0.28, depthWrite: false });
  const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(460, 460).rotateX(-Math.PI / 2), shadowMat);
  shadowCatcher.position.y = 0.04;
  shadowCatcher.receiveShadow = true;
  shadowCatcher.renderOrder = -10;
  shadowCatcher.raycast = () => {};
  scene.add(shadowCatcher);

  // ---- boundary outline
  if (data.boundary.length > 2) {
    const pts: number[] = [];
    let last: [number, number] | null = null;
    for (const p of data.boundary) {
      const x = px(p[0]) * 1.012, z = pz(p[1]) * 1.012;
      if (last && Math.hypot(last[0] - x, last[1] - z) < 0.15) continue;
      pts.push(x, 0.06, z);
      last = [x, z];
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const line = new THREE.LineLoop(
      g,
      new THREE.LineBasicMaterial({ color: 0x3b4863, transparent: true, opacity: 0.55 }),
    );
    scene.add(line);
  }

  // ---- wards
  const wardGroup = new THREE.Group();
  scene.add(wardGroup);
  const wards: WardRec[] = [];
  const wardById = new Map<string, WardRec>();
  const wardMeshes: THREE.Mesh[] = [];
  const neutralWardCol = new THREE.Color(NEUTRAL_WARD);
  const inkCol = new THREE.Color('#2a3650');
  let wardsAnimating = true; // first frame applies everything

  const tmpPulse = new THREE.Color();
  const applyWard = (w: WardRec, env = 0, pcol?: THREE.Color) => {
    // flat wards are a faint tint over the real map; colour and opacity grow with height
    const lift = Math.sqrt(clamp01((w.h - BASE_H) / (MAX_H - BASE_H)));
    w.mesh.scale.y = w.h;
    w.mesh.castShadow = w.h > 0.5;
    w.mat.color.copy(w.col);
    w.mat.opacity = Math.min(1, 0.16 + 0.84 * lift + (w.outline ? 0.12 : 0));
    w.mat.emissive.copy(w.col).multiplyScalar(w.outline ? 0.12 : 0.04);
    w.lineMat.color.copy(w.col).lerp(inkCol, 0.5 + 0.25 * lift);
    w.lineMat.opacity = 0.4 + 0.55 * lift;
    if (env > 0 && pcol) {
      w.mat.color.lerp(pcol, env * 0.55);
      w.mat.opacity = Math.min(1, w.mat.opacity + env * 0.4);
      w.lineMat.color.lerp(tmpPulse.copy(pcol).multiplyScalar(0.7), env);
      w.lineMat.opacity = Math.min(1, w.lineMat.opacity + env * 0.5);
    }
    const wantTrans = w.mat.opacity < 0.92;
    if (w.mat.transparent !== wantTrans) {
      w.mat.transparent = wantTrans;
      w.mat.needsUpdate = true;
    }
  };
  let totalPts = 0;
  for (const sw of data.wards) for (const r of sw.rings) totalPts += r.length;
  const ringMinDist = totalPts > 150000 ? 0.16 : totalPts > 50000 ? 0.11 : 0.07;

  for (const sw of data.wards) {
    const shapes: THREE.Shape[] = [];
    const linePts: number[] = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ring of sw.rings) {
      for (const p of ring) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
      const pts = cleanRing(ring, ringMinDist, px, pz);
      if (pts.length < 3) continue;
      shapes.push(new THREE.Shape(pts));
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        linePts.push(a.x, 1, -a.y, b.x, 1, -b.y);
      }
    }
    if (!shapes.length) continue;
    let geo: THREE.ExtrudeGeometry;
    try {
      geo = new THREE.ExtrudeGeometry(shapes, { depth: 1, bevelEnabled: false, curveSegments: 1 });
    } catch {
      continue;
    }
    geo.rotateX(-Math.PI / 2); // shape y (north) → -z, depth → +y
    const pos = geo.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const c = 0.74 + 0.26 * clamp01(pos.getY(i));
      colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = c;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.deleteAttribute('uv');

    const mat = new THREE.MeshLambertMaterial({
      color: neutralWardCol.clone(), vertexColors: true, transparent: true, opacity: 0.14,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.scale.y = BASE_H;
    mesh.receiveShadow = true;
    mesh.userData.wardIndex = wards.length;

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePts, 3));
    const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4 });
    const line = new THREE.LineSegments(lineGeo, lineMat);
    line.raycast = () => {};
    mesh.add(line);
    wardGroup.add(mesh);

    const rec: WardRec = {
      id: sw.id, mesh, mat, lineMat, rings: sw.rings, bbox: [minX, minY, maxX, maxY],
      linePts, fatGeo: null, hl: null, hlMat: null, outline: null, scan: null, scanMat: null,
      pulses: [], phase: Math.random(),
      h: BASE_H, fromH: BASE_H, toH: BASE_H,
      col: neutralWardCol.clone(), fromCol: neutralWardCol.clone(), toCol: neutralWardCol.clone(),
      t0: 0, dur: 0, active: false,
    };
    applyWard(rec);
    wards.push(rec);
    wardById.set(sw.id, rec);
    wardMeshes.push(mesh);
  }

  const locateWard = (lon: number, lat: number): number => {
    for (let i = 0; i < wards.length; i++) {
      const w = wards[i], b = w.bbox;
      if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
      for (const r of w.rings) if (pointInRing(lon, lat, r)) return i;
    }
    return -1;
  };
  const wardTop = (idx: number) => (idx >= 0 ? wards[idx].h : 0);

  // ---- fat outlines (lazily built): persistent selection highlight + pulse scan ring
  const makeFat = (w: WardRec, width: number, additive: boolean): { line: LineSegments2; mat: LineMaterial } => {
    if (!w.fatGeo) w.fatGeo = new LineSegmentsGeometry().setPositions(w.linePts);
    const mat = new LineMaterial({ color: 0xffffff, linewidth: width, transparent: true, depthWrite: false });
    void additive; // additive glow does not read on a light map
    const line = new LineSegments2(w.fatGeo, mat);
    line.raycast = () => {};
    line.frustumCulled = false;
    line.renderOrder = 4;
    w.mesh.add(line);
    return { line, mat };
  };
  const pulsing = new Set<WardRec>();
  const outlined = new Set<WardRec>();
  const pulseCol = new THREE.Color();
  const updatePulses = (t: number, time: number) => {
    for (const w of pulsing) {
      let env = 0, r = 0, g = 0, b = 0, sum = 0;
      for (let i = w.pulses.length - 1; i >= 0; i--) {
        const p = w.pulses[i];
        const k = (t - p.t0) / p.dur;
        if (k >= 1) { w.pulses.splice(i, 1); continue; }
        if (k < 0) continue; // staggered start → glow travels across the district
        const e = Math.pow(Math.sin(Math.PI * k), 0.55);
        r += p.col.r * e; g += p.col.g * e; b += p.col.b * e; sum += e;
        if (e > env) env = e;
      }
      if (!w.pulses.length || sum <= 0) {
        if (w.scan) w.scan.visible = false;
        applyWard(w);
        if (!w.pulses.length) pulsing.delete(w);
        continue;
      }
      pulseCol.setRGB(r / sum, g / sum, b / sum);
      applyWard(w, env * (0.78 + 0.22 * Math.sin(time * 9 + w.phase * 6.28)), pulseCol);
      if (!w.scan) { const f = makeFat(w, 2.6, true); w.scan = f.line; w.scanMat = f.mat; }
      const s = (time * 0.85 + w.phase) % 1;
      w.scan.visible = true;
      w.scan.position.y = (s * (w.h + 2.6)) / w.h - 1; // world-space sweep: ground → above the roof
      (w.scanMat as LineMaterial).color.copy(pulseCol).multiplyScalar(0.85);
      (w.scanMat as LineMaterial).opacity = env * (1 - s * s);
    }
  };

  // ---- rivers (draped over ward tops): data.rivers, else the built-in Yamuna when the data is Delhi-sized and contains it
  const riverUniforms = { uTime: { value: 0 }, uDim: { value: 1 }, uColor: { value: new THREE.Color(0x3b97dc) } };
  const RIVER_W = Math.max(0.6, Math.min(1.5, proj.k * 0.008));
  const yamunaFits = proj.lonSpan < 2 && YAMUNA.some((p) => p[0] >= proj.bbox[0] && p[0] <= proj.bbox[2] && p[1] >= proj.bbox[1] && p[1] <= proj.bbox[3]);
  const riverLines: [number, number][][] = data.rivers ?? (yamunaFits ? [YAMUNA] : []);
  const riverMat = new THREE.ShaderMaterial({
    uniforms: riverUniforms,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `attribute float aD; varying vec2 vUv; varying float vD; void main(){ vUv = uv; vD = aD; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      uniform float uTime; uniform float uDim; uniform vec3 uColor; varying vec2 vUv; varying float vD;
      void main(){
        float d = abs(vUv.x - 0.5) * 2.0;
        float core = smoothstep(0.38, 0.16, d);
        float glow = pow(1.0 - d, 2.0) * 0.4;
        float flow = 0.72 + 0.28 * sin(vD * 0.9 - uTime * 2.6);
        float ends = smoothstep(0.0, 0.04, vUv.y) * smoothstep(1.0, 0.96, vUv.y);
        gl_FragColor = vec4(uColor, (core * 0.7 * flow + glow * 0.5) * uDim * ends);
      }`,
  });
  const rivers: { n: number; pos: Float32Array; attr: THREE.BufferAttribute; ward: number[]; y: Float32Array }[] = [];
  for (const rl of riverLines) {
    const ctrl = (rl ?? []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => new THREE.Vector3(px(p[0]), 0, pz(p[1])));
    if (ctrl.length < 2) continue;
    const curve = new THREE.CatmullRomCurve3(ctrl, false, 'catmullrom', 0.5);
    const len = curve.getLength();
    if (!(len > 0.5)) continue;
    const n = Math.max(12, Math.min(420, Math.round(len * 2.4)));
    const pts = curve.getSpacedPoints(n - 1);
    const pos = new Float32Array(n * 6), uv = new Float32Array(n * 4), aD = new Float32Array(n * 2);
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      let tx = b.x - a.x, tz = b.z - a.z;
      const l = Math.hypot(tx, tz) || 1;
      tx /= l; tz /= l;
      const nx = -tz * RIVER_W * 0.5, nz = tx * RIVER_W * 0.5;
      pos.set([p.x + nx, 0, p.z + nz, p.x - nx, 0, p.z - nz], i * 6);
      uv.set([0, i / (n - 1), 1, i / (n - 1)], i * 4);
      aD[i * 2] = aD[i * 2 + 1] = (i / (n - 1)) * len;
      if (i < n - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const geo = new THREE.BufferGeometry();
    const attr = new THREE.BufferAttribute(pos, 3);
    geo.setAttribute('position', attr);
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aD', new THREE.BufferAttribute(aD, 1));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, riverMat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    mesh.raycast = () => {};
    scene.add(mesh);
    rivers.push({ n, pos, attr, ward: pts.map((p) => locateWard(unLon(p.x), unLat(p.z))), y: new Float32Array(n) });
  }
  const updateRiver = () => {
    for (const rv of rivers) {
      const { n, y, pos } = rv;
      for (let i = 0; i < n; i++) y[i] = wardTop(rv.ward[i]) + 0.16;
      for (let i = 0; i < n; i++) {
        // light smoothing so steps between wards become short ramps
        const v = Math.max(y[Math.max(0, i - 1)], y[i], y[Math.min(n - 1, i + 1)]);
        pos[i * 6 + 1] = v;
        pos[i * 6 + 4] = v;
      }
      rv.attr.needsUpdate = true;
    }
  };

  // ---- smog
  let smog = 0, smogFrom = 0, smogTo = 0, smogT0 = 0, smogDur = 0, smogActive = true;
  const smogColor = new THREE.Color(0x8f7d66);
  const smogLayers: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial; speed: THREE.Vector2; weight: number }[] = [];
  const smogGeo = new THREE.PlaneGeometry(420, 420).rotateX(-Math.PI / 2);
  const layerDefs: [number, number, number, number, number][] = [
    // y, repeat, speedX, speedY, weight
    [1.6, 2.2, 0.006, 0.003, 1.0],
    [5.5, 1.7, -0.004, 0.005, 0.85],
    [10.5, 2.6, 0.005, -0.004, 0.75],
    [17, 1.4, -0.003, -0.002, 0.7],
    [26, 2.0, 0.002, 0.004, 0.6],
  ];
  for (const [y, rep, sx, sy, weight] of layerDefs) {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: texNoise }, uOffset: { value: new THREE.Vector2(Math.random(), Math.random()) },
        uRepeat: { value: rep }, uOpacity: { value: 0 }, uColor: { value: smogColor },
      },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        uniform sampler2D uMap; uniform vec2 uOffset; uniform float uRepeat; uniform float uOpacity; uniform vec3 uColor;
        varying vec2 vUv;
        void main(){
          float a = texture2D(uMap, vUv * uRepeat + uOffset).a;
          float b = texture2D(uMap, vUv * uRepeat * 0.47 - uOffset * 1.7 + 0.31).a;
          float n = clamp(a * 0.9 + b * 1.1, 0.0, 1.0);
          n = smoothstep(0.08, 0.85, n);
          float edge = smoothstep(0.5, 0.18, distance(vUv, vec2(0.5)));
          gl_FragColor = vec4(uColor * (0.75 + 0.35 * n), n * edge * uOpacity);
        }`,
    });
    const mesh = new THREE.Mesh(smogGeo, mat);
    mesh.position.y = y;
    mesh.renderOrder = 5;
    mesh.visible = false;
    mesh.raycast = () => {};
    scene.add(mesh);
    smogLayers.push({ mesh, mat, speed: new THREE.Vector2(sx, sy), weight });
  }

  const MOTES = 1400;
  const motePos = new Float32Array(MOTES * 3);
  for (let i = 0; i < MOTES; i++) {
    const r = Math.sqrt(Math.random()) * 110, a = Math.random() * Math.PI * 2;
    motePos[i * 3] = Math.cos(a) * r;
    motePos[i * 3 + 1] = 0.8 + Math.pow(Math.random(), 1.6) * 34;
    motePos[i * 3 + 2] = Math.sin(a) * r;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const moteMat = new THREE.PointsMaterial({
    map: texGlow, color: 0x8a7558, size: 1.5, sizeAttenuation: true, transparent: true, opacity: 0,
    depthWrite: false, fog: false,
  });
  const motes = new THREE.Points(moteGeo, moteMat);
  motes.renderOrder = 6;
  motes.visible = false;
  motes.raycast = () => {};
  scene.add(motes);

  const hemiClear = new THREE.Color(0xf4f8ff), hemiSmog = new THREE.Color(0xdcc9ad);
  const skyClear = new THREE.Color(SKY_TOP), skySmog = new THREE.Color('#a9a69b');
  const applySmog = () => {
    // grey-brown haze: tints sky + horizon, pulls the fog in and lays drifting haze sheets over the city; never opaque
    const s = smog;
    bg.copy(CLEAR_BG).lerp(SMOG_BG, Math.pow(s, 1.1));
    fog.color.copy(bg);
    fog.near = 190 - 150 * s;
    fog.far = 900 - 520 * s;
    skyUniforms.uTop.value.copy(skyClear).lerp(skySmog, s);
    for (const l of smogLayers) {
      l.mat.uniforms.uOpacity.value = Math.pow(s, 1.2) * 0.17 * l.weight;
      l.mesh.visible = s > 0.01;
    }
    moteMat.opacity = s * 0.22;
    motes.visible = s > 0.01;
    hemi.color.copy(hemiClear).lerp(hemiSmog, s);
    sun.intensity = 2.1 - 0.7 * s;
    riverUniforms.uDim.value = 1 - 0.4 * s;
    shadowMat.opacity = 0.28 * (1 - 0.55 * s); // haze softens shadows
  };

  // ---- beacons
  const beaconGroup = new THREE.Group();
  scene.add(beaconGroup);
  const beacons: BeaconRec[] = [];
  const beaconById = new Map<string, BeaconRec>();
  // person-pin silhouette (torso + head) so beacons read as residents, not dots
  const sphereGeo = new THREE.LatheGeometry(
    ([[0, -1], [0.56, -1], [0.66, -0.62], [0.6, -0.2], [0.42, 0.06], [0.2, 0.18], [0.2, 0.24], [0.4, 0.36], [0.5, 0.6], [0.4, 0.86], [0.2, 0.99], [0, 1.03]] as [number, number][])
      .map(([r, y]) => new THREE.Vector2(r, y)),
    14,
  );
  const neutralBeaconCol = new THREE.Color(NEUTRAL_BEACON);
  // white sticker rim (inverted hull) so pins read on the map; dark ink when selected
  const shellMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide, fog: false });
  const shellSelMat = new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide, fog: false });

  for (const sb of data.beacons) {
    const group = new THREE.Group();
    const coreMat = new THREE.MeshLambertMaterial({ color: neutralBeaconCol.clone(), fog: false });
    const core = new THREE.Mesh(sphereGeo, coreMat);
    const shell = new THREE.Mesh(sphereGeo, shellMat);
    shell.scale.setScalar(1.17);
    shell.raycast = () => {};
    core.add(shell);
    const glowMat = new THREE.SpriteMaterial({
      map: texGlow, color: neutralBeaconCol.clone(), transparent: true, opacity: 0.15,
      depthWrite: false, fog: false,
    });
    const glow = new THREE.Sprite(glowMat);
    const pulseMat = new THREE.SpriteMaterial({
      map: texRing, transparent: true, opacity: 0, depthWrite: false, fog: false,
    });
    const pulseSprite = new THREE.Sprite(pulseMat);
    pulseSprite.visible = false;
    const haloMat = new THREE.SpriteMaterial({
      map: texHalo, transparent: true, opacity: 0, depthWrite: false, depthTest: false, fog: false,
    });
    const halo = new THREE.Sprite(haloMat);
    halo.visible = false;
    glow.renderOrder = 10; pulseSprite.renderOrder = 11; halo.renderOrder = 12; core.renderOrder = 9;
    for (const o of [core, glow, pulseSprite, halo]) o.raycast = () => {};
    group.add(core, glow, pulseSprite, halo);
    beaconGroup.add(group);
    const rec: BeaconRec = {
      id: sb.id, x: px(sb.lon), z: pz(sb.lat), ward: locateWard(sb.lon, sb.lat),
      group, core, coreMat, glow, glowMat, pulseSprite, pulseMat, halo, haloMat,
      col: neutralBeaconCol.clone(), fromCol: neutralBeaconCol.clone(), toCol: neutralBeaconCol.clone(),
      inten: NEUTRAL_BEACON_INTENSITY, fromI: NEUTRAL_BEACON_INTENSITY, toI: NEUTRAL_BEACON_INTENSITY,
      t0: 0, dur: 0, active: false, pulse: false, ringCol: null, haloOp: 0,
      phase: Math.random() * Math.PI * 2, radius: 0.4,
    };
    group.position.set(rec.x, 2, rec.z);
    beacons.push(rec);
    beaconById.set(sb.id, rec);
  }

  // stems (one draw call)
  const stemPos = new Float32Array(Math.max(1, beacons.length) * 6);
  const stemCol = new Float32Array(Math.max(1, beacons.length) * 6);
  const stemGeo = new THREE.BufferGeometry();
  const stemPosAttr = new THREE.BufferAttribute(stemPos, 3);
  const stemColAttr = new THREE.BufferAttribute(stemCol, 3);
  stemGeo.setAttribute('position', stemPosAttr);
  stemGeo.setAttribute('color', stemColAttr);
  const stems = new THREE.LineSegments(
    stemGeo,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false, fog: false }),
  );
  stems.frustumCulled = false;
  stems.renderOrder = 8;
  stems.raycast = () => {};
  scene.add(stems);

  // ---- crowd: thousands of tiny residents, one InstancedMesh, per-instance colour, standing on the ward tops
  const crowdBaseGeo = new THREE.LatheGeometry(
    ([[0, 0], [0.5, 0], [0.62, 0.5], [0.46, 1.04], [0.2, 1.2], [0.42, 1.4], [0.5, 1.62], [0.38, 1.88], [0, 2.03]] as [number, number][])
      .map(([r, y]) => new THREE.Vector2(r, y)),
    6,
  );
  crowdBaseGeo.deleteAttribute('uv');
  const crowdMat = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 1 } },
    vertexShader: `
      attribute vec3 aColor; uniform float uScale; varying vec3 vColor;
      void main(){
        // lighter head, darker feet and a darker silhouette rim: a small figure that holds its shape on a light map
        float facing = abs(normalize(mat3(viewMatrix) * normal).z);
        vColor = aColor * (0.76 + 0.15 * position.y) * mix(0.5, 1.0, smoothstep(0.1, 0.8, facing));
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position * uScale, 1.0);
      }`,
    fragmentShader: `varying vec3 vColor; void main(){ gl_FragColor = vec4(vColor, 1.0); }`,
  });
  // soft ground shadow under every figure, offset away from the sun; shares the crowd's instance matrices
  const crowdShadowGeo = new THREE.CircleGeometry(0.8, 10).rotateX(-Math.PI / 2).translate(-0.5, 0.02, -0.24);
  const crowdShadowMat = new THREE.ShaderMaterial({
    uniforms: crowdMat.uniforms, transparent: true, depthWrite: false,
    vertexShader: `uniform float uScale; varying vec2 vP; void main(){ vP = position.xz - vec2(-0.5, -0.24); gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position * uScale, 1.0); }`,
    fragmentShader: `varying vec2 vP; void main(){ gl_FragColor = vec4(0.08, 0.11, 0.2, smoothstep(0.8, 0.2, length(vP)) * 0.36); }`,
  });
  interface Crowd {
    mesh: THREE.InstancedMesh; n: number; ward: Int32Array; seed: Float32Array;
    cur: Float32Array; from: Float32Array; to: Float32Array; colAttr: THREE.InstancedBufferAttribute;
    t0: number; dur: number; active: boolean;
  }
  let crowd: Crowd | null = null;
  let crowdHeightsDirty = false;
  const crowdColCache = new Map<string, [number, number, number]>();
  const crowdTmpCol = new THREE.Color();
  /** CSS colour → linear RGB (cached). */
  const crowdColor = (css: unknown): [number, number, number] => {
    const key = typeof css === 'string' && css ? css : NEUTRAL_CROWD;
    let c = crowdColCache.get(key);
    if (c) return c;
    try { crowdTmpCol.set(key); } catch { crowdTmpCol.set(NEUTRAL_CROWD); }
    const lr = crowdTmpCol.r, lg = crowdTmpCol.g, lb = crowdTmpCol.b;
    crowdTmpCol.convertLinearToSRGB();
    const mx = Math.max(crowdTmpCol.r, crowdTmpCol.g, crowdTmpCol.b), mn = Math.min(crowdTmpCol.r, crowdTmpCol.g, crowdTmpCol.b);
    const sat = mx > 1e-4 ? (mx - mn) / mx : 0;
    const k = clamp01((sat - 0.36) / 0.3);
    const gain = 0.92 + 0.08 * k; // no bloom any more: colours are shown as passed, greys a touch quieter
    c = [lr * gain, lg * gain, lb * gain];
    if (crowdColCache.size > 4096) crowdColCache.clear();
    crowdColCache.set(key, c);
    return c;
  };
  const disposeCrowd = () => {
    if (!crowd) return;
    scene.remove(crowd.mesh);
    crowd.mesh.geometry.dispose();
    crowd.mesh.dispose();
    crowd = null;
  };
  const updateCrowdHeights = () => {
    if (!crowd) return;
    const m = crowd.mesh.instanceMatrix.array as Float32Array;
    for (let i = 0; i < crowd.n; i++) m[i * 16 + 13] = wardTop(crowd.ward[i]) + 0.03;
    crowd.mesh.instanceMatrix.needsUpdate = true;
  };
  const updateCrowdColors = (t: number) => {
    const c = crowd;
    if (!c || !c.active) return;
    const k = c.dur <= 0 ? 1 : clamp01((t - c.t0) / c.dur);
    const { cur, from, to, seed } = c;
    for (let i = 0; i < c.n; i++) {
      // small per-person delay so the crowd shimmers into its new colours instead of switching as one slab
      const e = k >= 1 ? 1 : easeOut(clamp01(k * 1.35 - seed[i] * 0.35));
      const o = i * 3;
      cur[o] = from[o] + (to[o] - from[o]) * e;
      cur[o + 1] = from[o + 1] + (to[o + 1] - from[o + 1]) * e;
      cur[o + 2] = from[o + 2] + (to[o + 2] - from[o + 2]) * e;
    }
    c.colAttr.needsUpdate = true;
    if (k >= 1) c.active = false;
  };

  // ---- overlay projection (HTML speech bubbles etc.)
  const frameCbs = new Set<() => void>();
  const projWardCache = new Map<string, number>();
  const projV = new THREE.Vector3();

  // ---- selection: beam + ring
  let selected: BeaconRec | null = null;
  const beamMat = (opacity: number) =>
    new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0xffffff) }, uOpacity: { value: opacity }, uTime: riverUniforms.uTime },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 uColor; uniform float uOpacity; uniform float uTime; varying vec2 vUv;
        void main(){
          float f = pow(1.0 - vUv.y, 1.6);
          float shimmer = 0.85 + 0.15 * sin(vUv.y * 60.0 - uTime * 5.0);
          gl_FragColor = vec4(uColor, f * shimmer * uOpacity);
        }`,
    });
  const BEAM_H = 80;
  const beamInnerMat = beamMat(0.9);
  const beamOuterMat = beamMat(0.2);
  const beamInner = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, BEAM_H, 12, 1, true).translate(0, BEAM_H / 2, 0), beamInnerMat);
  const beamOuter = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 1.1, BEAM_H, 20, 1, true).translate(0, BEAM_H / 2, 0), beamOuterMat);
  const beam = new THREE.Group();
  beam.add(beamInner, beamOuter);
  beam.visible = false;
  beam.renderOrder = 13;
  beamInner.raycast = () => {}; beamOuter.raycast = () => {};
  scene.add(beam);
  const selRingMat = new THREE.SpriteMaterial({
    map: texRing, color: INK, transparent: true, opacity: 0.95, depthWrite: false, depthTest: false, fog: false,
  });
  const selRing = new THREE.Sprite(selRingMat);
  selRing.visible = false;
  selRing.renderOrder = 14;
  selRing.raycast = () => {};
  scene.add(selRing);
  const selGround = new THREE.Mesh(
    new THREE.RingGeometry(1.6, 2.0, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide, fog: false }),
  );
  selGround.visible = false;
  selGround.raycast = () => {};
  scene.add(selGround);

  // ---- execution point pings (small pooled expanding rings over evaluated residents)
  const PING_POOL = 8;
  const pingGeo = new THREE.RingGeometry(0.65, 1.0, 32).rotateX(-Math.PI / 2);
  const pings: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t0: number; dur: number; active: boolean; ward: number }[] = [];
  for (let i = 0; i < PING_POOL; i++) {
    const mat = new THREE.MeshBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, fog: false });
    const mesh = new THREE.Mesh(pingGeo, mat);
    mesh.visible = false;
    mesh.renderOrder = 12;
    mesh.raycast = () => {};
    scene.add(mesh);
    pings.push({ mesh, mat, t0: 0, dur: 650, active: false, ward: -1 });
  }
  let pingCursor = 0;

  // ---- arcs
  const arcGroup = new THREE.Group();
  scene.add(arcGroup);
  const arcTime = riverUniforms.uTime;
  const clearArcs = () => {
    for (const c of [...arcGroup.children]) {
      const m = c as THREE.Mesh;
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      arcGroup.remove(c);
    }
  };

  // ---- camera fly
  let fly: { p0: THREE.Vector3; p1: THREE.Vector3; t0v: THREE.Vector3; t1v: THREE.Vector3; start: number; dur: number } | null = null;
  const flyTo = (pos: THREE.Vector3, target: THREE.Vector3, ms: number) => {
    if (ms <= 0) {
      camera.position.copy(pos);
      controls.target.copy(target);
      controls.update();
      fly = null;
      return;
    }
    fly = { p0: camera.position.clone(), p1: pos.clone(), t0v: controls.target.clone(), t1v: target.clone(), start: now(), dur: ms };
  };
  const onControlStart = () => {
    fly = null;
    controls.autoRotate = false; // gentle auto-rotate until the user interacts
  };
  controls.addEventListener('start', onControlStart);

  // ---- picking
  let pickBeaconCb: ((id: string | null) => void) | null = null;
  let hoverCb: ((id: string | null, screen: { x: number; y: number } | null) => void) | null = null;
  let pickWardCb: ((id: string | null) => void) | null = null;
  const raycaster = new THREE.Raycaster();
  const tmpV = new THREE.Vector3();
  const tmpV2 = new THREE.Vector2();
  const pointer = { x: 0, y: 0, inside: false, down: false, downX: 0, downY: 0 };
  let hoverId: string | null = null;
  let hoverSX = 0, hoverSY = 0;

  const pickBeaconAt = (clientX: number, clientY: number): { rec: BeaconRec; sx: number; sy: number } | null => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const pxPerUnitAt1 = rect.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    let best: { rec: BeaconRec; sx: number; sy: number } | null = null;
    let bestScore = 1;
    for (const b of beacons) {
      tmpV.copy(b.group.position);
      const dist = tmpV.distanceTo(camera.position);
      tmpV.project(camera);
      if (tmpV.z < -1 || tmpV.z > 1) continue;
      const sx = rect.left + (tmpV.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-tmpV.y * 0.5 + 0.5) * rect.height;
      const rpx = (b.radius / Math.max(dist, 0.001)) * pxPerUnitAt1;
      const thresh = Math.max(14, rpx * 2.2);
      const score = Math.hypot(sx - clientX, sy - clientY) / thresh;
      if (score < bestScore) { bestScore = score; best = { rec: b, sx, sy }; }
    }
    return best;
  };

  const pickWardAt = (clientX: number, clientY: number): string | null => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    tmpV2.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(tmpV2, camera);
    const hits = raycaster.intersectObjects(wardMeshes, false);
    if (!hits.length) return null;
    const idx = hits[0].object.userData.wardIndex as number;
    return wards[idx]?.id ?? null;
  };

  const onPointerMove = (e: PointerEvent) => { pointer.x = e.clientX; pointer.y = e.clientY; pointer.inside = true; };
  const onPointerLeave = () => { pointer.inside = false; };
  const onPointerDown = (e: PointerEvent) => {
    pointer.down = true; pointer.downX = e.clientX; pointer.downY = e.clientY;
    pointer.x = e.clientX; pointer.y = e.clientY; pointer.inside = true;
  };
  const onPointerUp = (e: PointerEvent) => {
    if (!pointer.down) return;
    pointer.down = false;
    if (e.button !== 0) return;
    if (Math.hypot(e.clientX - pointer.downX, e.clientY - pointer.downY) > 5) return; // drag, not click
    const hit = pickBeaconAt(e.clientX, e.clientY);
    if (hit) {
      pickBeaconCb?.(hit.rec.id);
    } else {
      pickBeaconCb?.(null);
      pickWardCb?.(pickWardAt(e.clientX, e.clientY));
    }
  };
  const onPointerCancel = () => { pointer.down = false; };
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);

  const updateHover = () => {
    const hit = pointer.inside && !pointer.down ? pickBeaconAt(pointer.x, pointer.y) : null;
    const id = hit ? hit.rec.id : null;
    if (id !== hoverId) {
      hoverId = id;
      canvas.style.cursor = id ? 'pointer' : '';
      if (hit) { hoverSX = hit.sx; hoverSY = hit.sy; }
      hoverCb?.(id, hit ? { x: hit.sx, y: hit.sy } : null);
    } else if (hit && (Math.abs(hit.sx - hoverSX) > 0.5 || Math.abs(hit.sy - hoverSY) > 0.5)) {
      hoverSX = hit.sx; hoverSY = hit.sy;
      hoverCb?.(id, { x: hit.sx, y: hit.sy });
    }
  };

  // ---- resize
  const resize = () => {
    const w = Math.max(1, container.clientWidth), h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(w, h);
    camera.aspect = w / h;
    applyInset();
  };
  let inset = 0, insetTo = 0, insetY = 0, insetYTo = 0;
  const applyInset = () => {
    const w = Math.max(1, container.clientWidth), h = Math.max(1, container.clientHeight);
    if (Math.abs(inset) < 0.5 && Math.abs(insetY) < 0.5) camera.clearViewOffset();
    else camera.setViewOffset(w, h, -inset, -insetY, w, h);
    camera.updateProjectionMatrix();
  };
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(container);

  // ---- frame loop
  let raf = 0;
  let last = now();
  let time = 0;
  const ink = new THREE.Color(INK);
  const tmpC = new THREE.Color();

  const frame = () => {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    const t = now();
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    time += dt;
    riverUniforms.uTime.value = time;
    if (inset !== insetTo || insetY !== insetYTo) {
      const k = Math.min(1, dt * 7);
      inset += (insetTo - inset) * k; if (Math.abs(insetTo - inset) < 0.5) inset = insetTo;
      insetY += (insetYTo - insetY) * k; if (Math.abs(insetYTo - insetY) < 0.5) insetY = insetYTo;
      applyInset();
    }

    // wards
    if (wardsAnimating) {
      crowdHeightsDirty = true;
      renderer.shadowMap.needsUpdate = true;
      let any = false;
      for (const w of wards) {
        if (!w.active) continue;
        const k = w.dur <= 0 ? 1 : clamp01((t - w.t0) / w.dur);
        const e = easeInOut(k);
        w.h = w.fromH + (w.toH - w.fromH) * e;
        w.col.copy(w.fromCol).lerp(w.toCol, e);
        applyWard(w);
        if (k >= 1) w.active = false; else any = true;
      }
      updateRiver();
      wardsAnimating = any;
    }
    if (pulsing.size) updatePulses(t, time);

    // smog
    if (smogActive) {
      const k = smogDur <= 0 ? 1 : clamp01((t - smogT0) / smogDur);
      smog = smogFrom + (smogTo - smogFrom) * easeInOut(k);
      applySmog();
      if (k >= 1) smogActive = false;
    }
    if (smog > 0.01) {
      for (const l of smogLayers) {
        const o = l.mat.uniforms.uOffset.value as THREE.Vector2;
        o.x += l.speed.x * dt; o.y += l.speed.y * dt;
      }
      motes.rotation.y += dt * 0.012;
    }

    // beacons
    for (let i = 0; i < beacons.length; i++) {
      const b = beacons[i];
      if (b.active) {
        const k = b.dur <= 0 ? 1 : clamp01((t - b.t0) / b.dur);
        const e = easeOut(k);
        b.inten = b.fromI + (b.toI - b.fromI) * e;
        b.col.copy(b.fromCol).lerp(b.toCol, e);
        if (k >= 1) b.active = false;
      }
      const isSel = b === selected;
      const radius = (0.8 + 0.55 * b.inten) * (isSel ? 1.4 : 1);
      b.radius = radius;
      const top = wardTop(b.ward);
      const y = top + 1.3 + radius + Math.sin(time * 1.4 + b.phase) * 0.14;
      b.group.position.set(b.x, y, b.z);
      b.core.scale.setScalar(radius);
      b.coreMat.color.copy(b.col);
      b.coreMat.emissive.copy(b.col).multiplyScalar(0.18 + 0.2 * b.inten);
      (b.core.children[0] as THREE.Mesh).material = isSel ? shellSelMat : shellMat;
      const gs = radius * (3.2 + 2.2 * b.inten);
      b.glow.scale.set(gs, gs, 1);
      b.glowMat.color.copy(b.col);
      b.glowMat.opacity = 0.1 + 0.3 * b.inten;

      if (b.pulse) {
        const p = (time * 0.65 + b.phase) % 1;
        const ps = radius * (2 + 6 * p);
        b.pulseSprite.visible = true;
        b.pulseSprite.scale.set(ps, ps, 1);
        b.pulseMat.color.copy(b.col);
        b.pulseMat.opacity = Math.pow(1 - p, 1.5) * 0.95;
      } else if (b.pulseSprite.visible) {
        b.pulseSprite.visible = false;
      }

      const haloTarget = b.ringCol ? 1 : 0;
      b.haloOp += (haloTarget - b.haloOp) * Math.min(1, dt * 8);
      if (b.haloOp > 0.01) {
        const hs = radius * 4.2 * (1 + 0.07 * Math.sin(time * 3 + b.phase));
        b.halo.visible = true;
        b.halo.scale.set(hs, hs, 1);
        if (b.ringCol) b.haloMat.color.copy(b.ringCol);
        b.haloMat.opacity = b.haloOp;
        b.haloMat.rotation = time * 0.9;
      } else if (b.halo.visible) {
        b.halo.visible = false;
      }

      const o = i * 6;
      stemPos[o] = b.x; stemPos[o + 1] = top; stemPos[o + 2] = b.z;
      stemPos[o + 3] = b.x; stemPos[o + 4] = y - radius; stemPos[o + 5] = b.z;
      const dim = 0.85;
      stemCol[o] = b.col.r * dim * 0.3; stemCol[o + 1] = b.col.g * dim * 0.3; stemCol[o + 2] = b.col.b * dim * 0.3;
      stemCol[o + 3] = b.col.r * dim; stemCol[o + 4] = b.col.g * dim; stemCol[o + 5] = b.col.b * dim;
    }
    if (beacons.length) { stemPosAttr.needsUpdate = true; stemColAttr.needsUpdate = true; }

    // selection
    if (selected) {
      const p = selected.group.position;
      beam.visible = true;
      beam.position.copy(p);
      tmpC.copy(selected.col).lerp(ink, 0.3);
      (beamInnerMat.uniforms.uColor.value as THREE.Color).copy(tmpC);
      (beamOuterMat.uniforms.uColor.value as THREE.Color).copy(selected.col);
      selRing.visible = true;
      selRing.position.copy(p);
      const rs = selected.radius * (4.2 + 0.5 * Math.sin(time * 4));
      selRing.scale.set(rs, rs, 1);
      selGround.visible = true;
      selGround.position.set(selected.x, wardTop(selected.ward) + 0.1, selected.z);
      const gsc = 1 + 0.18 * Math.sin(time * 3);
      selGround.scale.set(gsc, 1, gsc);
      (selGround.material as THREE.MeshBasicMaterial).color.copy(tmpC);
    } else if (beam.visible) {
      beam.visible = false; selRing.visible = false; selGround.visible = false;
    }

    // execution point pings
    for (const pg of pings) {
      if (!pg.active) continue;
      const k = clamp01((t - pg.t0) / pg.dur);
      if (k >= 1) { pg.active = false; pg.mesh.visible = false; continue; }
      const s = 0.8 + easeOut(k) * 5.2;
      pg.mesh.position.y = wardTop(pg.ward) + 0.35;
      pg.mesh.scale.set(s, 1, s);
      pg.mat.opacity = (1 - k) * (1 - k) * 0.92;
    }

    // camera
    if (fly) {
      const k = clamp01((t - fly.start) / fly.dur);
      const e = easeInOut(k);
      camera.position.lerpVectors(fly.p0, fly.p1, e);
      controls.target.lerpVectors(fly.t0v, fly.t1v, e);
      if (k >= 1) fly = null;
    }
    controls.update(dt);
    camera.updateMatrixWorld();
    sky.position.copy(camera.position);

    // crowd
    if (crowd) {
      if (crowdHeightsDirty) updateCrowdHeights();
      if (crowd.active) updateCrowdColors(t);
      // keep figures a few pixels tall when the camera is far out; true size when close
      crowdMat.uniforms.uScale.value = Math.min(2.4, Math.max(1, camera.position.distanceTo(controls.target) / 115));
    }
    crowdHeightsDirty = false;

    updateHover();
    composer.render(dt);
    if (frameCbs.size) for (const cb of [...frameCbs]) { try { cb(); } catch (err) { console.error(err); } }
  };
  raf = requestAnimationFrame(frame);

  // ---------------------------------------------------------------- API
  const api: CityScene = {
    setWardValues(values, animateMs = 900) {
      const t = now();
      for (const w of wards) {
        const v = Object.prototype.hasOwnProperty.call(values, w.id) ? values[w.id] : undefined;
        w.fromH = w.h;
        w.fromCol.copy(w.col);
        if (v) {
          w.toH = BASE_H + clamp01(Number.isFinite(v.height) ? v.height : 0) * (MAX_H - BASE_H);
          try { w.toCol.set(v.color); } catch { w.toCol.copy(neutralWardCol); }
        } else {
          w.toH = BASE_H;
          w.toCol.copy(neutralWardCol);
        }
        w.t0 = t; w.dur = animateMs; w.active = true;
      }
      wardsAnimating = true;
    },

    setBeaconStates(states, animateMs = 600) {
      const t = now();
      for (const b of beacons) {
        const s = Object.prototype.hasOwnProperty.call(states, b.id) ? states[b.id] : undefined;
        b.fromI = b.inten;
        b.fromCol.copy(b.col);
        if (s) {
          b.toI = clamp01(Number.isFinite(s.intensity) ? s.intensity : 0);
          try { b.toCol.set(s.color); } catch { b.toCol.copy(neutralBeaconCol); }
          b.pulse = !!s.pulse;
          if (s.ring) {
            if (!b.ringCol) b.ringCol = new THREE.Color();
            try { b.ringCol.set(s.ring); } catch { b.ringCol.set(0xffffff); }
          } else {
            b.ringCol = null;
          }
        } else {
          b.toI = NEUTRAL_BEACON_INTENSITY;
          b.toCol.copy(neutralBeaconCol);
          b.pulse = false;
          b.ringCol = null;
        }
        b.t0 = t; b.dur = animateMs; b.active = true;
      }
    },

    setSmog(level, animateMs = 1500) {
      smogFrom = smog;
      smogTo = clamp01(Number.isFinite(level) ? level : 0);
      smogT0 = now();
      smogDur = animateMs;
      smogActive = true;
    },

    setArcs(arcs) {
      clearArcs();
      arcs.forEach((a, i) => {
        const x0 = px(a.from[0]), z0 = pz(a.from[1]), x1 = px(a.to[0]), z1 = pz(a.to[1]);
        const d = Math.hypot(x1 - x0, z1 - z0);
        if (d < 0.01) return;
        const apex = Math.max(7, Math.min(34, d * 0.42 + 5));
        const y0 = 1.0;
        const curve = new THREE.QuadraticBezierCurve3(
          new THREE.Vector3(x0, y0, z0),
          new THREE.Vector3((x0 + x1) / 2, apex * 2 - y0, (z0 + z1) / 2),
          new THREE.Vector3(x1, y0, z1),
        );
        const geo = new THREE.TubeGeometry(curve, 48, 0.17, 6, false);
        const mat = new THREE.ShaderMaterial({
          uniforms: {
            uTime: arcTime, uColor: { value: new THREE.Color(a.color) },
            uPhase: { value: (i * 0.37) % 1 }, uSpeed: { value: 0.45 + 6 / Math.max(d, 12) },
          },
          transparent: true, depthWrite: false, depthTest: false,
          vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
          fragmentShader: `
            uniform float uTime; uniform vec3 uColor; uniform float uPhase; uniform float uSpeed; varying vec2 vUv;
            void main(){
              float p = fract(vUv.x - uTime * uSpeed + uPhase);
              float comet = pow(p, 7.0);
              float ends = smoothstep(0.0, 0.05, vUv.x) * smoothstep(1.0, 0.95, vUv.x);
              vec3 c = mix(uColor * 0.85, vec3(1.0), comet * 0.3);
              gl_FragColor = vec4(c, (0.3 + 0.7 * comet) * (0.25 + 0.75 * ends));
            }`,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.renderOrder = 7;
        mesh.frustumCulled = false;
        mesh.raycast = () => {};
        arcGroup.add(mesh);
      });
    },

    setSelected(beaconId) {
      selected = beaconId ? beaconById.get(beaconId) ?? null : null;
    },

    focus(lon, lat, opts) {
      const distance = opts?.distance ?? 42;
      const ms = opts?.ms ?? 1400;
      const wi = locateWard(lon, lat);
      const target = new THREE.Vector3(px(lon), wi >= 0 ? wards[wi].toH * 0.6 : 0, pz(lat));
      const dir = new THREE.Vector3(camera.position.x - controls.target.x, 0, camera.position.z - controls.target.z);
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
      dir.normalize();
      const elev = 0.62;
      const pos = new THREE.Vector3(
        target.x + dir.x * Math.cos(elev) * distance,
        target.y + Math.sin(elev) * distance,
        target.z + dir.z * Math.cos(elev) * distance,
      );
      flyTo(pos, target, ms);
    },

    resetCamera(ms = 1400) {
      flyTo(HOME_POS, HOME_TARGET, ms);
    },

    setInset(dx, dy = 0) { insetTo = dx; insetYTo = dy; },

    setAutoRotate(on) {
      controls.autoRotate = on;
    },

    onPickBeacon(cb) { pickBeaconCb = cb; },
    onHoverBeacon(cb) { hoverCb = cb; },
    onPickWard(cb) { pickWardCb = cb; },

    pulseWards(wardIds, color, ms = 1800) {
      const col = new THREE.Color();
      try { col.set(color); } catch { col.set(0xffffff); }
      const dur = Math.max(200, Number.isFinite(ms) ? ms : 1800);
      const recs = wardIds.map((id) => wardById.get(id)).filter((w): w is WardRec => !!w);
      if (!recs.length) return;
      // sweep west → east so the glow visibly travels across the district
      recs.sort((a, b) => a.bbox[0] + a.bbox[2] - (b.bbox[0] + b.bbox[2]));
      const stagger = Math.min(700, dur * 0.35);
      const t = now();
      recs.forEach((w, i) => {
        const delay = recs.length > 1 ? (i / (recs.length - 1)) * stagger : 0;
        if (w.pulses.length > 6) w.pulses.shift();
        w.pulses.push({ col, t0: t + delay, dur: dur - stagger * 0.5 });
        pulsing.add(w);
      });
    },

    pulsePoint(lon, lat, color, ms = 680) {
      const pg = pings[pingCursor++ % PING_POOL];
      pg.ward = locateWard(lon, lat);
      pg.mesh.position.set(px(lon), wardTop(pg.ward) + 0.35, pz(lat));
      try { pg.mat.color.set(color); } catch { pg.mat.color.set(0x2dd4bf); }
      pg.t0 = now();
      pg.dur = Math.max(200, ms);
      pg.active = true;
      pg.mesh.visible = true;
    },

    setWardOutline(wardIds, color = '#ffffff') {
      const col = new THREE.Color();
      try { col.set(color); } catch { col.set(0xffffff); }
      if (Math.min(col.r, col.g, col.b) > 0.6) col.set(INK); // white/near-white would vanish on the light map
      for (const w of outlined) {
        w.outline = null;
        if (w.hl) w.hl.visible = false;
        applyWard(w);
      }
      outlined.clear();
      for (const id of wardIds ?? []) {
        const w = wardById.get(id);
        if (!w) continue;
        if (!w.hl) { const f = makeFat(w, 3.2, false); w.hl = f.line; w.hlMat = f.mat; w.hl.renderOrder = 5; }
        w.outline = col;
        (w.hlMat as LineMaterial).color.copy(col);
        w.hl.visible = true;
        applyWard(w);
        outlined.add(w);
      }
    },

    setCrowd(points) {
      disposeCrowd();
      const n = points.length;
      if (!n) return;
      const geo = crowdBaseGeo.clone();
      const neutral = crowdColor(NEUTRAL_CROWD);
      const cur = new Float32Array(n * 3);
      const ward = new Int32Array(n);
      const seed = new Float32Array(n);
      const mesh = new THREE.InstancedMesh(geo, crowdMat, n);
      const m = mesh.instanceMatrix.array as Float32Array;
      for (let i = 0; i < n; i++) {
        const p = points[i];
        const wi = locateWard(p.lon, p.lat);
        ward[i] = wi;
        const r = Math.random();
        seed[i] = r;
        const s = CROWD_SCALE * (0.82 + 0.36 * ((r * 7.13) % 1)), o = i * 16;
        m[o] = s; m[o + 5] = s * (0.9 + 0.25 * ((r * 3.71) % 1)); m[o + 10] = s; m[o + 15] = 1;
        m[o + 12] = px(p.lon); m[o + 13] = wardTop(wi) + 0.03; m[o + 14] = pz(p.lat);
        cur[i * 3] = neutral[0]; cur[i * 3 + 1] = neutral[1]; cur[i * 3 + 2] = neutral[2];
      }
      const colAttr = new THREE.InstancedBufferAttribute(cur, 3);
      colAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aColor', colAttr);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.raycast = () => {}; // never pickable, never blocks beacon/ward picking
      mesh.renderOrder = 6;
      const shadow = new THREE.InstancedMesh(crowdShadowGeo, crowdShadowMat, n);
      shadow.instanceMatrix = mesh.instanceMatrix;
      shadow.frustumCulled = false;
      shadow.raycast = () => {};
      mesh.add(shadow);
      scene.add(mesh);
      crowd = { mesh, n, ward, seed, cur, from: cur.slice(), to: cur.slice(), colAttr, t0: 0, dur: 0, active: false };
    },

    setCrowdColors(colors, animateMs = 600) {
      const c = crowd;
      if (!c) return;
      c.from.set(c.cur);
      for (let i = 0; i < c.n; i++) {
        const rgb = crowdColor(colors[i]);
        c.to[i * 3] = rgb[0]; c.to[i * 3 + 1] = rgb[1]; c.to[i * 3 + 2] = rgb[2];
      }
      c.t0 = now();
      c.dur = Number.isFinite(animateMs) ? Math.max(0, animateMs) : 600;
      c.active = true;
      if (c.dur <= 0) updateCrowdColors(c.t0);
    },

    project(lon, lat, lift = 2.5) {
      const key = lon + ',' + lat;
      let wi = projWardCache.get(key);
      if (wi === undefined) {
        wi = locateWard(lon, lat);
        if (projWardCache.size > 8192) projWardCache.clear();
        projWardCache.set(key, wi);
      }
      const w = canvas.clientWidth, h = canvas.clientHeight;
      camera.updateMatrixWorld();
      projV.set(px(lon), wardTop(wi) + lift, pz(lat)).applyMatrix4(camera.matrixWorldInverse);
      const inFront = projV.z < -camera.near;
      projV.applyMatrix4(camera.projectionMatrix);
      const x = (projV.x * 0.5 + 0.5) * w, y = (-projV.y * 0.5 + 0.5) * h;
      return { x, y, visible: inFront && x >= 0 && x <= w && y >= 0 && y <= h };
    },

    onFrame(cb) {
      frameCbs.add(cb);
      return () => { frameCbs.delete(cb); };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      frameCbs.clear();
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      clearArcs();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mat = (m as { material?: THREE.Material | THREE.Material[] }).material;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else if (mat) { (mat as { map?: THREE.Texture | null }).map?.dispose(); mat.dispose(); }
      });
      crowdBaseGeo.dispose();
      crowdMat.dispose();
      crowdShadowGeo.dispose();
      crowdShadowMat.dispose();
      pingGeo.dispose();
      tileGeo.dispose();
      for (const tex of [texGlow, texRing, texHalo, texNoise]) tex.dispose();
      composer.dispose();
      renderer.dispose();
      if (canvas.parentElement === container) container.removeChild(canvas);
      pickBeaconCb = hoverCb = pickWardCb = null;
    },
  };

  return api;
}
