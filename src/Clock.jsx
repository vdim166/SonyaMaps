import { useEffect, useState } from 'react';

// Игровые часы: сколько игровых миллисекунд проходит за одну реальную
const SPEEDS = [['Pause', 0], ['Real time', 1], ['1 hour/s', 3600], ['1 day/s', 86400], ['1 month/s', 2592000]];

export default function Clock() {
  const [time, setTime] = useState(() => Date.now());
  const [speed, setSpeed] = useState(1);
  useEffect(() => {
    if (!speed) return;
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now(), passed = now - last;
      last = now;
      setTime((t) => t + passed * speed);
    }, 200);
    return () => clearInterval(id);
  }, [speed]);
  return (
    <>
      <time>{new Date(time).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
      <select value={speed} onChange={(e) => setSpeed(+e.target.value)}>
        {SPEEDS.map(([label, v]) => <option key={v} value={v}>{label}</option>)}
      </select>
    </>
  );
}
