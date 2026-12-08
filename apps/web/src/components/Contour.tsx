import { useEffect, useMemo, useState } from 'react';

const WIDTH = 1200;
const STEP = 16;

/** A seeded pseudo-random sequence, so the texture is the same on every load. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * One flowing contour line. It is a sum of waves whose wavelengths divide the width exactly,
 * so the line repeats seamlessly and the drift loop has no visible seam.
 */
function line(baseY: number, rnd: () => number): string {
  const waves = [1, 2, 3].map((k) => ({
    k: k + Math.floor(rnd() * 2),
    amp: (14 / k) * (0.6 + rnd()),
    phase: rnd() * Math.PI * 2,
  }));
  const points: string[] = [];
  for (let x = 0; x <= WIDTH * 2; x += STEP) {
    const y = waves.reduce(
      (s, w) => s + w.amp * Math.sin((x / WIDTH) * Math.PI * 2 * w.k + w.phase),
      baseY,
    );
    points.push(`${x === 0 ? 'M' : 'L'}${x} ${y.toFixed(1)}`);
  }
  return points.join(' ');
}

/**
 * Our own flowing contour texture (docs/UI.md 3): amber lines on dark cocoa. Used only in the
 * sidebar and the Overview header band, never behind tables or small text. It drifts over 20 s,
 * pauses when the tab is hidden, and stands still under reduced motion.
 */
export function Contour({
  height,
  lines = 14,
  seed = 7,
}: {
  height: number;
  lines?: number;
  seed?: number;
}) {
  const paths = useMemo(() => {
    const rnd = seeded(seed);
    const colours = ['var(--texture-1)', 'var(--texture-2)', 'var(--texture-3)'];
    return Array.from({ length: lines }, (_, i) => ({
      d: line(((i + 0.5) / lines) * height, rnd),
      stroke: colours[i % 3],
      width: 1 + rnd() * 0.6,
      opacity: 0.55 + rnd() * 0.35,
    }));
  }, [height, lines, seed]);

  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const onChange = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute inset-0 overflow-hidden ${hidden ? 'contour-paused' : ''}`}
    >
      <svg
        className="contour-drift h-full"
        style={{ width: '200%' }}
        viewBox={`0 0 ${WIDTH * 2} ${height}`}
        preserveAspectRatio="none"
      >
        {paths.map((p, i) => (
          <path
            key={i}
            d={p.d}
            fill="none"
            stroke={p.stroke}
            strokeWidth={p.width}
            strokeOpacity={p.opacity}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
    </div>
  );
}
