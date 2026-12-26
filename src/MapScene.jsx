import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import cities from './cities.json';

const label = (c) => c[0];
import { R, findCell, findExact, oceanCanvas } from './worldData';

// position = (долгота, широта, высота). uT — кривизна: 0 плоскость, 1 сфера
const vertex = /* glsl */ `
uniform float uT, uScale; uniform bool uVector;
attribute float aId; varying float vId;
varying vec2 vUv; varying float vLight;
void main() {
  float lon = position.x, lat = position.y, h = position.z * uScale;
  vec3 p = vec3(lon * ${R}.0, lat * ${R}.0, h);
  vec3 n = vec3(0.0, 0.0, 1.0);
  if (uT > 0.001) {
    float a = lon * uT, b = lat * uT, r = ${R}.0 / uT;
    n = vec3(cos(b) * sin(a), sin(b), cos(b) * cos(a));
    p = n * (r + h);
    p.z += ${R}.0 * uT - r;
  }
  vUv = uVector ? vec2(lon / 6.2831853 + 0.5, lat / 3.1415927 + 0.5) : uv; vId = aId;
  float diffuse = max(dot(normalize(normalMatrix * n), normalize(vec3(-0.4, 0.5, 0.8))), 0.0);
  vLight = mix(1.0, 0.45 + 0.65 * diffuse, uT);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const fragment = /* glsl */ `
uniform sampler2D uMap, uIds, uPal; uniform bool uSurface, uVector; varying float vId; uniform vec3 uColor; uniform float uLevel;
varying vec2 vUv; varying float vLight;
void main() {
  vec3 c = uColor;
  if (uSurface) {
    vec2 t = floor(texture2D(uIds, vUv).rg * 255.0 + 0.5);
    float id = uVector ? floor(vId + 0.5) : (uLevel > 0.5 ? 0.0 : t.x + t.y * 256.0);
    if (id < 0.5) c = texture2D(uMap, vUv).rgb;
    else {
      c = texture2D(uPal, vec2((mod(id, 256.0) + 0.5) / 256.0, (floor(id / 256.0) + 0.5) / 32.0)).rgb;
    }
  }
  gl_FragColor = vec4(c * vLight, 1.0);
}`;

const rgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255);

function geometry(points, h) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(points.flatMap(([x, y]) => [x, y, h]), 3));
  return g;
}

export default function MapScene({ world, owners, hover, selected, level, onLevel, view, onView, onHover, onPick }) {
  const { camera, gl } = useThree();
  const controls = useRef();
  const uT = useMemo(() => ({ value: 0 }), []);
  const goal = useRef({ dist: null, lon: 0, lat: 0 });

  // Текстуры: идентификаторы стран и палитра владельцев
  const tex = useMemo(() => {
    const ids = new THREE.DataTexture(new Uint8Array(world.ids.buffer), world.width, world.height, THREE.RGFormat);
    const pal = new THREE.DataTexture(new Uint8Array(256 * 32 * 4), 256, 32);
    ids.needsUpdate = pal.needsUpdate = true;
    return { ids, pal, ocean: new THREE.CanvasTexture(oceanCanvas()) };
  }, [world]);
  const uLevel = useMemo(() => ({ value: 0 }), []);
  uLevel.value = level;

  const uScale = useMemo(() => ({ value: 1 }), []);
  const labels = useRef();
  const shown = useRef();

  // Векторная заливка: чёткие границы на любом зуме (только плоский режим)
  const vector = useMemo(() => {
    const pos = [], ids = [];
    for (const r of world.regions) for (const rings of r.shapes) {
      const [outer, ...holes] = rings.map((ring) => ring.map(([x, y]) => new THREE.Vector2(x, y)));
      const faces = THREE.ShapeUtils.triangulateShape(outer, holes);
      const all = [outer, ...holes].flat();
      for (const face of faces) for (const i of face) {
        pos.push(all[i].x * Math.PI / 180, all[i].y * Math.PI / 180, 0.0005);
        ids.push(r.id + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aId', new THREE.Float32BufferAttribute(ids, 1));
    return g;
  }, [world]);

  // Слой подписей городов поверх WebGL
  useEffect(() => {
    const c = document.createElement('canvas');
    c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
    gl.domElement.parentElement.appendChild(c);
    labels.current = c;
    return () => c.remove();
  }, [gl]);

  const mats = useMemo(() => {
    const make = (color, surface = false, vec = false) => new THREE.ShaderMaterial({
      vertexShader: vertex, fragmentShader: fragment, side: THREE.DoubleSide,
      uniforms: { uT, uScale, uVector: { value: vec }, uLevel, uSurface: { value: surface }, uMap: { value: tex.ocean }, uIds: { value: tex.ids },
        uPal: { value: tex.pal }, uColor: { value: new THREE.Vector3(...rgb(color)) } },
    });
    return { surface: make('#ffffff', true), vector: make('#ffffff', true, true), border: make('#111315'), state: make('#4d463a'), hover: make('#ffe9a8'), selected: make('#ffffff') };
  }, [tex, uT]);

  const geo = useMemo(() => ({
    surface: new THREE.PlaneGeometry(Math.PI * 2, Math.PI, 256, 128),
    border: geometry(world.countries.flatMap((r) => r.edges), 0.0015),
    state: geometry(world.regions.flatMap((r) => r.edges), 0.001),
  }), [world]);

  // Захват и выделение: переписываем только палитру
  useEffect(() => {
    world.regions.forEach(({ id }) => {
      const hit = selected != null && (level ? id === selected : owners[id] === owners[selected]);
      const c = rgb(world.countries[owners[id]].color).map((v) => Math.min(255, v * (hit ? 1.25 : 1) * 255));
      tex.pal.image.data.set([...c, 255], (id + 1) * 4);
    });
    tex.pal.needsUpdate = true;
  }, [owners, selected, level, tex, world]);

  // Издалека подсвечиваем страну, вблизи — штат
  const outline = (id, h) => id == null ? null
    : geometry(level ? world.regions[id].edges : world.countries[owners[id]].edges, h);
  const hoverGeo = useMemo(() => outline(hover, 0.0025), [hover, level, owners, world]);
  const selGeo = useMemo(() => outline(selected, 0.002), [selected, level, owners, world]);
  useEffect(() => () => hoverGeo?.dispose(), [hoverGeo]);
  useEffect(() => () => selGeo?.dispose(), [selGeo]);

  // Переключение режима: запоминаем точку, на которую смотрим, и задаём зум
  useEffect(() => {
    const c = controls.current, g = goal.current;
    if (view.globe) { g.lon = c.target.x / R; g.lat = c.target.y / R; }
    else {
      const d = camera.position.clone().sub(c.target).normalize();
      if (uT.value > 0.5) { g.lon = Math.atan2(d.x, d.z); g.lat = Math.asin(d.y); }
    }
    if (view.button) g.dist = view.globe ? 13 : 7;
  }, [view]);

  // Крупные города первыми; подписи не перекрывают друг друга
  const drawCities = (dist) => {
    const cv = labels.current;
    if (!cv) return;
    const w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (uT.value > 0.02 || dist > 3) return;
    camera.updateMatrixWorld();
    g.font = '13px Georgia, serif'; g.lineWidth = 3; g.strokeStyle = '#f3ecda';
    // Набор подписей зависит только от зума, а не от того, что сейчас в кадре
    let set = shown.current;
    if (!set || set.h !== h || Math.abs(Math.log2(dist / set.dist)) > 0.2) {
      const ppu = h / (2 * dist * Math.tan(camera.fov * Math.PI / 360)); // пикселей на единицу карты
      const buckets = new Map(), list = [];
      // Чем ближе камера, тем меньше порог населения
      const minPop = dist < 0.15 ? 0 : 1e6 * Math.min(1, (dist / 2.5) ** 2);
      for (const city of cities) {
        if (city[3] < minPop && !city[4]) continue;
        const x = city[1] * Math.PI / 180 * R * ppu, y = -city[2] * Math.PI / 180 * R * ppu;
        const box = [x - 4, y - 9, x + 10 + g.measureText(label(city)).width, y + 9];
        const keys = [];
        for (let a = Math.floor(box[0] / 200); a <= Math.floor(box[2] / 200); a++)
          for (let b = Math.floor(box[1] / 20); b <= Math.floor(box[3] / 20); b++) keys.push(`${a}:${b}`);
        const hit = keys.some((k) => buckets.get(k)?.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]));
        if (hit) continue;
        keys.forEach((k) => (buckets.get(k) ?? buckets.set(k, []).get(k)).push(box));
        list.push([label(city), city[1], city[2], city[3], city[4]]);
      }
      set = shown.current = { dist, h, list };
    }
    const v = new THREE.Vector3();
    for (const [name, lon, lat, , capital] of set.list) {
      v.set(lon * Math.PI / 180 * R, lat * Math.PI / 180 * R, 0).project(camera);
      const x = (v.x + 1) * w / 2, y = (1 - v.y) * h / 2;
      // Запас по краям, чтобы длинные названия не исчезали на границе экрана
      if (x < -250 || x > w + 10 || y < -20 || y > h + 20) continue;
      g.fillStyle = capital ? '#8c1c13' : '#17130c';
      g.beginPath(); g.arc(x, y, capital ? 4 : 2.5, 0, 7); g.fill();
      g.strokeText(name, x + 7, y + 4); g.fillText(name, x + 7, y + 4);
    }
  };

  useFrame((_, dt) => {
    const c = controls.current, g = goal.current;
    const offset = camera.position.clone().sub(c.target);
    let dist = offset.length();
    // Гистерезис: зум переключает режим без дрожания на пороге
    if (g.dist === null) {
      if (!view.globe && dist > 10.5) onView({ globe: true });
      if (view.globe && dist < 9.5) onView({ globe: false });
    } else {
      dist = THREE.MathUtils.damp(dist, g.dist, 4, dt);
      if (Math.abs(dist - g.dist) < 0.05) g.dist = null;
    }
    const next = view.globe || uT.value > 0.02 ? 0 : dist < 4 ? 1 : 0;
    if (next !== level) onLevel(next);
    uT.value = THREE.MathUtils.damp(uT.value, view.globe ? 1 : 0, 4, dt);
    const moving = Math.abs(uT.value - (view.globe ? 1 : 0)) > 0.01;
    const dir = offset.normalize();
    const k = 1 - Math.exp(-5 * dt);
    if (view.globe) {
      c.target.lerp(new THREE.Vector3(), k);
      if (moving) dir.lerp(new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - g.lat, g.lon), k).normalize();
    } else {
      dir.lerp(new THREE.Vector3(0, 0, 1), k).normalize();
      if (moving) c.target.lerp(new THREE.Vector3(g.lon * R, g.lat * R, 0), k);
      // Не даём увести карту за край
      const x = THREE.MathUtils.clamp(c.target.x, -Math.PI * R, Math.PI * R);
      const y = THREE.MathUtils.clamp(c.target.y, -Math.PI * R / 2, Math.PI * R / 2);
      c.target.set(x, y, c.target.z * (1 - k));
    }
    camera.position.copy(c.target).addScaledVector(dir, dist);
    c.update();
    // Глубина и высота слоёв зависят от расстояния
    const near = Math.min(0.1, dist * 0.2);
    if (camera.near !== near) { camera.near = near; camera.updateProjectionMatrix(); }
    uScale.value = Math.min(1, dist * 0.1);
    drawCities(dist);
  });

  // Выбор: сдвиг вершин идёт в шейдере, поэтому луч пересекаем аналитически
  useEffect(() => {
    const el = gl.domElement, ray = new THREE.Raycaster(), hit = new THREE.Vector3();
    let down = null;
    const cellAt = (e) => {
      const b = el.getBoundingClientRect();
      ray.setFromCamera({ x: ((e.clientX - b.left) / b.width) * 2 - 1, y: 1 - ((e.clientY - b.top) / b.height) * 2 }, camera);
      if (uT.value < 0.02) {
        if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), hit)) return null;
        if (Math.abs(hit.x) > Math.PI * R) return null;
        const find = camera.position.z < 2 ? findExact : findCell;
        return find(world, hit.x / R, hit.y / R);
      }
      if (uT.value < 0.98 || !ray.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), R), hit)) return null;
      return findCell(world, Math.atan2(hit.x, hit.z), Math.asin(hit.y / hit.length()));
    };
    const move = (e) => onHover(cellAt(e)?.region ?? null);
    const press = (e) => { down = [e.clientX, e.clientY]; };
    const release = (e) => {
      if (e.button === 0 && down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) onPick(cellAt(e));
      down = null;
    };
    const events = { pointermove: move, pointerdown: press, pointerup: release };
    Object.entries(events).forEach(([n, f]) => el.addEventListener(n, f));
    return () => Object.entries(events).forEach(([n, f]) => el.removeEventListener(n, f));
  }, [world, camera, gl, onHover, onPick]);

  const common = { frustumCulled: false };
  return (
    <>
      <mesh geometry={geo.surface} material={mats.surface} {...common} />
      {level > 0 && <mesh geometry={vector} material={mats.vector} {...common} />}
      {level > 0 && <lineSegments geometry={geo.state} material={mats.state} {...common} />}
      <lineSegments geometry={geo.border} material={mats.border} {...common} />
      {selGeo && <lineSegments geometry={selGeo} material={mats.selected} {...common} />}
      {hoverGeo && <lineSegments geometry={hoverGeo} material={mats.hover} {...common} />}
      <OrbitControls
        ref={controls} minDistance={0.04} zoomToCursor={!view.globe} maxDistance={16} screenSpacePanning
        enableRotate={view.globe} enablePan={!view.globe}
        mouseButtons={{ LEFT: view.globe ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY }}
        touches={{ ONE: view.globe ? THREE.TOUCH.ROTATE : THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN }}
        onStart={() => { goal.current.dist = null; }}
      />
    </>
  );
}
