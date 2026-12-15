import type { ScenarioInfo } from '../../shared/types';

export interface GeoWard { id: string; name: string; district: string; rings: [number, number][][]; cx: number; cy: number }
export interface Geo { wards: GeoWard[]; boundary: [number, number][]; cosLat: number; sigma: number }

type Ring = [number, number][];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Feature = { properties: Record<string, any>; geometry: { type: string; coordinates: any } };

function outerRings(f: Feature): Ring[] {
  const g = f.geometry;
  if (!g) return [];
  if (g.type === 'Polygon') return [g.coordinates[0] as Ring];
  if (g.type === 'MultiPolygon') return (g.coordinates as Ring[][]).map((poly) => poly[0]);
  return [];
}
function area(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return Math.abs(a / 2);
}
function centroid(r: Ring): [number, number] {
  let x = 0, y = 0;
  for (const p of r) { x += p[0]; y += p[1]; }
  return [x / r.length, y / r.length];
}
function inside(pt: [number, number], r: Ring): boolean {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if (r[i][1] > pt[1] !== r[j][1] > pt[1] && pt[0] < ((r[j][0] - r[i][0]) * (pt[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  }
  return c;
}

export async function loadGeo(info: ScenarioInfo): Promise<Geo> {
  const fc = (await (await fetch(`/data/${info.geo.file}`)).json()) as { features: Feature[] };
  let groups: { name: string; rings: Ring[] }[] = [];
  if (info.geo.groupFile) {
    const gfc = (await (await fetch(`/data/${info.geo.groupFile}`)).json()) as { features: Feature[] };
    groups = gfc.features.map((f) => ({ name: String(f.properties[info.geo.groupProp!]), rings: outerRings(f) }));
  }
  const wards: GeoWard[] = [];
  fc.features.forEach((f, i) => {
    // keep only sizeable parts of multi-part shapes (drops tiny islands)
    let rings = outerRings(f).filter((r) => r.length >= 4);
    if (!rings.length) return;
    const maxA = Math.max(...rings.map(area));
    rings = rings.filter((r) => area(r) > maxA * 0.03).slice(0, 6);
    const big = rings.reduce((a, b) => (area(a) > area(b) ? a : b));
    const [cx, cy] = centroid(big);
    const name = String(f.properties[info.geo.nameProp] ?? `Area ${i + 1}`);
    let district = name;
    if (groups.length) {
      district = groups.find((g) => g.rings.some((r) => inside([cx, cy], r)))?.name ?? '';
      if (!district) {
        // centroid fell outside every district outline: take the nearest district centroid
        let best = Infinity;
        for (const g of groups) for (const r of g.rings) { const [gx, gy] = centroid(r); const d = (gx - cx) ** 2 + (gy - cy) ** 2; if (d < best) { best = d; district = g.name; } }
      }
    }
    wards.push({ id: String(f.properties[info.geo.idProp] ?? name) + (groups.length ? '' : ''), name, district, rings, cx, cy });
  });
  // de-duplicate ids
  const seen = new Map<string, number>();
  for (const w of wards) { const n = seen.get(w.id) ?? 0; seen.set(w.id, n + 1); if (n) w.id = `${w.id}#${n}`; }

  let boundary: [number, number][] = [];
  if (info.place === 'Delhi') {
    try { const b = (await (await fetch('/data/Delhi_Boundary.geojson')).json()) as { features: Feature[] }; boundary = outerRings(b.features[0])[0] ?? []; } catch { /* optional */ }
  }
  const lats = wards.map((w) => w.cy), lons = wards.map((w) => w.cx);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const cosLat = Math.cos((midLat * Math.PI) / 180);
  const span = Math.max((Math.max(...lons) - Math.min(...lons)) * cosLat, Math.max(...lats) - Math.min(...lats));
  return { wards, boundary, cosLat, sigma: span * 0.045 };
}
