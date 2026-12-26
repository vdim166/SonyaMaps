import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import MapScene from './MapScene';
import Clock from './Clock';
import { createWorld } from './worldData';

// Счётчик FPS пишет прямо в DOM, не вызывая ре-рендер
function Fps() {
  const ref = useRef();
  useEffect(() => {
    let frames = 0, last = performance.now(), id;
    const tick = (now) => {
      frames++;
      if (now - last > 500) {
        ref.current.textContent = `${Math.round((frames * 1000) / (now - last))} FPS`;
        frames = 0; last = now;
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  return <span ref={ref} />;
}

export default function App() {
  const world = useMemo(createWorld, []);
  const [owners, setOwners] = useState(() => world.regions.map((r) => r.country));
  const [hover, setHover] = useState(null);
  const [cell, setCell] = useState(null); // выбранная провинция
  const [faction, setFaction] = useState(() => world.countries.findIndex((r) => r.name === 'France')); // ваша страна
  const [brush, setBrush] = useState(false);
  const [view, setView] = useState({ globe: false });

  const [level, setLevel] = useState(0); // 0 страны, 1 штаты, 
  // Издалека захватывается вся страна, вблизи — только штат
  const paint = useCallback((id, f) => setOwners((o) => {
    const target = o[id];
    return o.map((v, i) => (i === id || (level === 0 && v === target) ? f : v));
  }), [level]);
  const pick = useCallback((c) => {
    setCell(c);
    if (c && brush) paint(c.region, faction);
  }, [brush, faction, paint]);

  const region = cell ? world.regions[cell.region] : null;
  const scope = !region ? [] : level ? [region] : world.regions.filter((r) => owners[r.id] === owners[region.id]);
  const sum = (k) => Math.round(scope.reduce((a, r) => a + r[k], 0) * 10) / 10;
  const me = world.countries[faction];

  return (
    <main>
      <Canvas camera={{ position: [0, 0, 8], fov: 35, near: 0.02, far: 100 }} dpr={[1, 2]}>
        <color attach="background" args={['#08141d']} />
        <MapScene world={world} owners={owners} hover={hover} selected={region?.id ?? null}
          view={view} onView={setView} onHover={setHover} onPick={pick}
          level={level} onLevel={setLevel} />
      </Canvas>

      <header>
        <button onClick={() => setView({ globe: !view.globe, button: true })}>
          {view.globe ? 'Show flat map' : 'Show globe'}
        </button>
        <Clock />
        <Fps />
      </header>

      <aside className="info">
        {region ? (
          <>
            <h2><i style={{ background: world.countries[owners[region.id]].color }} />{level ? region.name : world.countries[owners[region.id]].name}</h2>
            <p>{level ? `Region, controlled by ${world.countries[owners[region.id]].name}` : 'Zoom in to see its regions'}</p>
            <dl>
              <dt>Population (approx.)</dt><dd>{Math.round(sum('population')).toLocaleString('en-US')}</dd>
              <dt>Iron</dt><dd>{sum('iron')}</dd>
              <dt>Grain</dt><dd>{sum('grain')}</dd>
              <dt>Armies</dt><dd>{sum('army')}</dd>
            </dl>
            <button onClick={() => paint(region.id, faction)}>Annex to {me.name}</button>{' '}
            <button onClick={() => setFaction(owners[region.id])}>Play as {world.countries[owners[region.id]].name}</button>
          </>
        ) : <p>Click a country to inspect it.</p>}
      </aside>

      <aside className="legend">
        <div><i style={{ background: me.color }} />You are {me.name}</div>
        <div>Regions held: {owners.filter((o) => o === faction).length}</div>
        <label><input type="checkbox" checked={brush} onChange={(e) => setBrush(e.target.checked)} /> Paint on click</label>
        <button onClick={() => setOwners(world.regions.map((r) => r.country))}>Reset borders</button>
      </aside>
    </main>
  );
}
