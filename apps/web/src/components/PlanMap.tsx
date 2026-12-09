import { RotateCcw } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import type { AllocationWithPlaces } from '../lib/api';
import { DURATION, EASE } from '../lib/motion';
import { useCountUp } from '../lib/useCountUp';

const W = 440;
const H = 300;
const PAD = 36;

/** Nodes placed around the customer by their real direction and distance (a flat local projection). */
function project(a: AllocationWithPlaces) {
  const c = a.customer!;
  const km = a.nodes.map((n) => ({
    ...n,
    x: (n.lng - c.lng) * 111.32 * Math.cos((c.lat * Math.PI) / 180),
    y: -(n.lat - c.lat) * 110.57,
  }));
  const reach = Math.max(1, ...km.map((n) => Math.max(Math.abs(n.x), Math.abs(n.y))));
  const scale = Math.min((W / 2 - PAD) / reach, (H / 2 - PAD) / reach);
  return km.map((n) => ({ ...n, px: W / 2 + n.x * scale, py: H / 2 + n.y * scale }));
}

/**
 * The allocation, drawn. First the plan nearest-node-per-line would choose appears; then it
 * collapses into the plan the search chose and the shipment count updates (600 ms, replayable).
 * When both plans are the same, only ours is drawn.
 */
export function PlanMap({ data }: { data: AllocationWithPlaces }) {
  const reduce = useReducedMotion();
  const [run, setRun] = useState(0);
  const nodes = project(data);
  const chosen = new Set(data.selected.map((s) => s.node));
  const greedyEntry = data.rejected.find((r) => r.reason.includes('nearest node per line'));
  const greedy = new Set(greedyEntry?.nodes ?? []);
  const showGreedy = !reduce && greedy.size > 0;
  const shipments = useCountUp(showGreedy && run >= 0 ? data.shipments : data.shipments);
  const half = DURATION.allocation / 2;

  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-sm">
        <span>
          <span className="num text-2xl font-medium">{shipments}</span>{' '}
          <span className="text-muted">shipment{data.shipments === 1 ? '' : 's'}</span>
          {greedy.size > 0 && (
            <span className="text-muted">
              {' '}
              (nearest node per line: <span className="num">{greedy.size}</span>)
            </span>
          )}
        </span>
        {greedy.size > 0 && (
          <button
            onClick={() => setRun((r) => r + 1)}
            className="pressable inline-flex items-center gap-1 text-xs text-accent hover:underline"
          >
            <RotateCcw aria-hidden className="size-3.5" /> Replay
          </button>
        )}
      </div>
      <svg
        key={run}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full rounded-[var(--radius-control)] bg-surface-2"
        role="img"
        aria-label={`Customer with ${nodes.length} nodes. Chosen: ${[...chosen].join(', ')}.${greedy.size ? ` Nearest per line: ${[...greedy].join(', ')}.` : ''}`}
      >
        {showGreedy &&
          nodes
            .filter((n) => greedy.has(n.id))
            .map((n) => (
              <motion.line
                key={`g-${n.id}`}
                x1={W / 2}
                y1={H / 2}
                x2={n.px}
                y2={n.py}
                stroke="var(--text-muted)"
                strokeWidth={1.5}
                strokeDasharray="5 4"
                initial={{ pathLength: 0, opacity: 1 }}
                animate={{ pathLength: [0, 1, 1], opacity: [1, 1, 0] }}
                transition={{ duration: DURATION.allocation * 2, times: [0, 0.4, 1], ease: EASE }}
              />
            ))}
        {nodes
          .filter((n) => chosen.has(n.id))
          .map((n) => (
            <motion.line
              key={`o-${n.id}`}
              x1={W / 2}
              y1={H / 2}
              x2={n.px}
              y2={n.py}
              stroke="var(--accent-text)"
              strokeWidth={2.5}
              initial={reduce ? false : { pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{
                duration: half,
                delay: showGreedy ? DURATION.allocation : 0,
                ease: EASE,
              }}
            />
          ))}
        {nodes.map((n) => (
          <g key={n.id}>
            <circle
              cx={n.px}
              cy={n.py}
              r={chosen.has(n.id) ? 7 : 5}
              fill={chosen.has(n.id) ? 'var(--accent-text)' : 'var(--surface)'}
              stroke={chosen.has(n.id) ? 'var(--accent-text)' : 'var(--text-muted)'}
              strokeWidth={1.5}
            />
            <text x={n.px + 10} y={n.py + 4} fontSize="11" fill="var(--text)" className="num">
              {n.id}
              {n.distanceKm !== null ? ` · ${n.distanceKm.toFixed(0)} km` : ''}
            </text>
          </g>
        ))}
        <rect x={W / 2 - 6} y={H / 2 - 6} width={12} height={12} rx={2} fill="var(--text)" />
        <text x={W / 2 + 10} y={H / 2 - 8} fontSize="11" fill="var(--text-muted)">
          customer
        </text>
      </svg>
      <p className="mt-2 flex flex-wrap gap-4 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-0.5 w-5 bg-accent" /> chosen plan
        </span>
        {greedy.size > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block w-5 border-t-2 border-dashed border-muted" />{' '}
            nearest node per line
          </span>
        )}
      </p>
    </div>
  );
}
