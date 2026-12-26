// Реальная карта: Natural Earth из npm-пакета world-atlas (попадает в сборку, без запросов в сеть)
import { feature, merge, neighbors } from 'topojson-client';
import topology from './map.json';

export const R = 2;
const TW = 8192, TH = 4096, RAD = Math.PI / 180;
const PALETTE = ['#b5655a','#6d8fb3','#7a9e6a','#c9a85a','#9a7aa8','#5f9e98','#c4845a','#a8a27a','#b9798f','#8c8fc2'];
const rand = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

// Разворачиваем долготу, чтобы кольцо не рвалось на 180-м меридиане
function unwrap(ring, ref) {
  let prev = ref ?? ring[0][0];
  const out = ring.map(([x, y]) => { x += Math.round((prev - x) / 360) * 360; prev = x; return [x, y]; });
  const first = out[0][0], last = out[out.length - 1][0];
  if (Math.abs(last - first) > 180) out.push([last, -90], [first, -90]); // Антарктида: замыкаем через полюс
  return out;
}

// Построчная заливка (even-odd) в растр идентификаторов стран
function fill(rings, id, ids) {
  const rows = new Map();
  for (const ring of rings) for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
    const [x1, y1] = [(ring[a][0] + 180) / 360 * TW, (ring[a][1] + 90) / 180 * TH];
    const [x2, y2] = [(ring[b][0] + 180) / 360 * TW, (ring[b][1] + 90) / 180 * TH];
    for (let y = Math.ceil(Math.min(y1, y2) - 0.5); y + 0.5 < Math.max(y1, y2); y++) {
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push(x1 + (y + 0.5 - y1) / (y2 - y1) * (x2 - x1));
    }
  }
  for (const [y, xs] of rows) {
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.ceil(xs[k] - 0.5); x + 0.5 < xs[k + 1]; x++) {
        const px = ((x % TW) + TW) % TW;
        ids[y * TW + px] = id + 1;
      }
    }
  }
}

// Пары точек для линий границ; длинные отрезки дробим, чтобы они гнулись вместе со сферой
function borderPoints(polygons) {
  const out = [];
  for (const polygon of polygons) for (const ring of polygon) for (let k = 1; k < ring.length; k++) {
    const [x1, y1] = ring[k - 1], [x2, y2] = ring[k];
    // Пропускаем искусственный шов на 180° и у полюса
    if (Math.abs(x2 - x1) > 180 || (Math.abs(x1) > 179.99 && Math.abs(x2) > 179.99) || y1 < -89.9) continue;
    const n = Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) / 2) || 1;
    const at = (t) => [(x1 + (x2 - x1) * t) * RAD, (y1 + (y2 - y1) * t) * RAD];
    for (let s = 0; s < n; s++) out.push(at(s / n), at((s + 1) / n));
  }
  return out;
}

const polys = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);

export function createWorld() {
  const object = topology.objects.s;
  const ids = new Uint16Array(TW * TH); // 0 = море, иначе номер штата + 1
  const countries = [], byName = new Map();
  const regions = feature(topology, object).features.map((f, id) => {
    const { name, country, pop } = f.properties;
    if (!byName.has(country)) {
      byName.set(country, countries.length);
      countries.push({ id: countries.length, name: country, states: [] });
    }
    const c = byName.get(country);
    countries[c].states.push(id);
    const polygons = polys(f.geometry), shapes = [];
    for (const polygon of polygons) {
      const outer = unwrap(polygon[0]);
      const rings = [outer, ...polygon.slice(1).map((r) => unwrap(r, outer[0][0]))];
      fill(rings, id, ids);
      shapes.push(rings);
    }
    return { id, name, population: pop, country: c, edges: borderPoints(polygons), shapes, cells: new Map() };
  });
  // Провинции и ресурсы: выборка растра с шагом 6 пикселей
  for (let y = 0; y < TH; y += 6) for (let x = 0; x < TW; x += 6) {
    const id = ids[y * TW + x];
    if (!id) continue;
    const p = province(id - 1, (x + 0.5) / TW * 360, (y + 0.5) / TH * 180);
    regions[id - 1].cells.set(p.id, p);
  }
  for (const r of regions) {
    r.provinces = Math.max(1, r.cells.size);
    for (const k of ['iron', 'grain', 'army']) r[k] = [...r.cells.values()].reduce((s, p) => s + p[k], 0);
    delete r.cells;
  }
  // Цвета стран: соседи различаются
  const near = neighbors(object.geometries);
  for (const c of countries) {
    const used = c.states.flatMap((s) => near[s]).map((n) => countries[regions[n].country].color);
    const order = PALETTE.map((_, k) => PALETTE[(k + c.id) % PALETTE.length]);
    c.color = order.find((col) => !used.includes(col)) ?? order[0];
    c.edges = borderPoints(polys(merge(topology, c.states.map((s) => object.geometries[s]))));
  }
  return { ids, regions, countries, width: TW, height: TH };
}

// Провинции: ячейки Вороного. Целочисленный хэш совпадает с шейдером бит в бит
export const CELL = 0.7; // градусы
const ihash = (x, y, k) => {
  let h = (Math.imul(x, 1597334677) ^ Math.imul(y, 3812015801) ^ k) >>> 0;
  h = Math.imul(h, 2246822519) >>> 0;
  return ((h ^ (h >>> 15)) >>> 8) / 16777216;
};
function province(region, lonDeg, latDeg) {
  const px = lonDeg / CELL, py = latDeg / CELL;
  let best = 9, cx = 0, cy = 0;
  for (let y = Math.floor(py) - 1; y <= Math.floor(py) + 1; y++)
    for (let x = Math.floor(px) - 1; x <= Math.floor(px) + 1; x++) {
      const d = Math.hypot(x + ihash(x, y, 1) - px, y + ihash(x, y, 2) - py);
      if (d < best) { best = d; cx = x; cy = y; }
    }
  const t = cy * 1000 + cx;
  return { id: t, cx, cy, region, iron: Math.floor(rand(t, 6) * 3), grain: Math.floor(rand(t, 7) * 5),
    army: rand(t, 4) > 0.93 ? 1 + Math.floor(rand(t, 5) * 5) : 0 };
}

export function findCell({ ids }, lon, lat) {
  const u = lon / (2 * Math.PI) + 0.5, v = lat / Math.PI + 0.5;
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return null;
  const id = ids[Math.floor(v * TH) * TW + Math.floor(u * TW)];
  return id ? province(id - 1, u * 360, v * 180) : null;
}

export function oceanCanvas() {
  const c = Object.assign(document.createElement('canvas'), { width: 1024, height: 512 });
  const g = c.getContext('2d');
  g.fillStyle = '#173247'; g.fillRect(0, 0, 1024, 512);
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = `rgba(${rand(i, 1) > 0.5 ? '90,140,160' : '5,15,30'},0.07)`;
    g.beginPath(); g.arc(rand(i, 2) * 1024, rand(i, 3) * 512, 2 + rand(i, 4) * 9, 0, 7); g.fill();
  }
  return c;
}

// Точный поиск региона по векторному контуру (нужен на крупном зуме)
export function findExact({ regions }, lon, lat) {
  const x = lon / RAD, y = lat / RAD;
  for (const r of regions) {
    r.box ??= r.shapes.map(([o]) => o.reduce((b, [px, py]) =>
      [Math.min(b[0], px), Math.min(b[1], py), Math.max(b[2], px), Math.max(b[3], py)], [999, 999, -999, -999]));
    for (let k = 0; k < r.shapes.length; k++) {
      const b = r.box[k];
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      let inside = false;
      for (const ring of r.shapes[k]) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[i], [x2, y2] = ring[j];
        if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) inside = !inside;
      }
      if (inside) return province(r.id, x + 180, y + 90);
    }
  }
  return null;
}
