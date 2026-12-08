import { RotateCcw } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useState } from 'react';
import type { SagaStep } from '../lib/api';
import { clock } from '../lib/format';
import { DURATION, EASE } from '../lib/motion';
import { STATES, TONE_FILL } from './StatusBadge';

interface Item {
  kind: 'step' | 'recovered';
  step: SagaStep;
  /** The replica that held the saga before a takeover. */
  previousReplica?: string;
}

/**
 * The saga timeline, the dashboard's signature (docs/UI.md 4). Each step is a node; a connector
 * line draws to every new step and the node fills with its state's colour, 300 ms per step. A
 * takeover after a crash shows as a break in the line with a "recovered" marker. Steps that
 * happened between two polls are animated in order, from the saved history; nothing is invented,
 * and steps already shown are never animated again.
 */
export function SagaTimeline({ steps }: { steps: SagaStep[] }) {
  const reduce = useReducedMotion();
  const items: Item[] = [];
  let replica: string | undefined;
  for (const s of steps) {
    // A step from a state to itself is the worker's takeover record, not a state change.
    if (s.from === s.to || (replica && s.replica !== replica && s.from !== 'STARTED')) {
      items.push({ kind: 'recovered', step: s, previousReplica: replica });
    }
    if (s.from !== s.to) items.push({ kind: 'step', step: s });
    replica = s.replica;
  }

  // Only items that arrive after the first render animate. When the list grows, everything from
  // the old length on is new (React's "store the previous value in state" pattern).
  const [prevLength, setPrevLength] = useState(items.length);
  const [firstNew, setFirstNew] = useState(items.length);
  if (items.length !== prevLength) {
    setPrevLength(items.length);
    setFirstNew(Math.min(prevLength, items.length));
  }

  return (
    <ol className="relative">
      {items.map((item, i) => {
        const fresh = !reduce && i >= firstNew;
        const delay = fresh ? (i - firstNew) * DURATION.step : 0;
        const isLast = i === items.length - 1;
        return item.kind === 'recovered' ? (
          <Recovered key={`r${i}`} item={item} fresh={fresh} delay={delay} isLast={isLast} />
        ) : (
          <Step key={`s${i}`} item={item} fresh={fresh} delay={delay} isLast={isLast} />
        );
      })}
    </ol>
  );
}

function Connector({ fresh, delay, dashed }: { fresh: boolean; delay: number; dashed?: boolean }) {
  return (
    <svg
      aria-hidden
      className="absolute left-[11px] top-6 h-[calc(100%-12px)] w-0.5 overflow-visible"
      preserveAspectRatio="none"
      viewBox="0 0 2 100"
    >
      <motion.path
        d="M1 0 L1 100"
        stroke="var(--border)"
        strokeWidth={2}
        strokeDasharray={dashed ? '4 4' : undefined}
        vectorEffect="non-scaling-stroke"
        initial={fresh ? { pathLength: 0 } : false}
        animate={{ pathLength: 1 }}
        transition={{ duration: DURATION.step, delay: delay + DURATION.step, ease: EASE }}
      />
    </svg>
  );
}

function Step({
  item,
  fresh,
  delay,
  isLast,
}: {
  item: Item;
  fresh: boolean;
  delay: number;
  isLast: boolean;
}) {
  const meta = STATES[item.step.to] ?? STATES.STARTED;
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      {!isLast && <Connector fresh={fresh} delay={delay} />}
      <motion.span
        aria-hidden
        className="relative z-10 mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-2"
        style={{ borderColor: TONE_FILL[meta.tone] }}
        initial={fresh ? { backgroundColor: 'var(--surface)', scale: 0.8 } : false}
        animate={{ backgroundColor: TONE_FILL[meta.tone], scale: 1 }}
        transition={{ duration: DURATION.step, delay, ease: EASE }}
      >
        <meta.Icon className="size-3.5 text-surface" />
      </motion.span>
      <div className="min-w-0">
        <p className="text-sm font-medium">{meta.label}</p>
        <p className="num text-xs text-muted">
          {clock(item.step.at)} · {item.step.replica}
        </p>
      </div>
    </li>
  );
}

function Recovered({
  item,
  fresh,
  delay,
  isLast,
}: {
  item: Item;
  fresh: boolean;
  delay: number;
  isLast: boolean;
}) {
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      {!isLast && <Connector fresh={fresh} delay={delay} dashed />}
      <motion.span
        aria-hidden
        className="relative z-10 mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-action bg-surface"
        initial={fresh ? { opacity: 0, scale: 0.8 } : false}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: DURATION.recovery, delay, ease: EASE }}
      >
        <RotateCcw className="size-3.5 text-accent" />
      </motion.span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-accent">Recovered</p>
        <p className="num text-xs text-muted">
          {clock(item.step.at)} · {item.previousReplica ?? '?'} → {item.step.replica}
        </p>
      </div>
    </li>
  );
}
