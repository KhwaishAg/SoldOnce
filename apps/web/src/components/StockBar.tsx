import { motion } from 'motion/react';
import { DURATION, EASE } from '../lib/motion';
import { useCountUp } from '../lib/useCountUp';

const SEGMENTS = [
  { key: 'sold', label: 'Sold', colour: 'var(--data-sold)' },
  { key: 'held', label: 'Held', colour: 'var(--data-held)' },
  { key: 'sellable', label: 'Sellable', colour: 'var(--data-sellable)' },
  { key: 'safety', label: 'Safety stock', colour: 'var(--data-safety)' },
] as const;

type Totals = Record<(typeof SEGMENTS)[number]['key'], number> & { initial: number };

function Legend({
  label,
  colour,
  value,
  initial,
}: {
  label: string;
  colour: string;
  value: number;
  initial: number;
}) {
  const n = useCountUp(value);
  return (
    <div className="flex items-center gap-2 text-sm">
      <span aria-hidden className="inline-block size-3 rounded-sm" style={{ background: colour }} />
      <span className="text-muted">{label}</span>
      <span className="num font-medium">{n}</span>
      <span className="num text-xs text-muted">
        {initial ? `${((value / initial) * 100).toFixed(1)}%` : ''}
      </span>
    </div>
  );
}

/**
 * All stock in one bar: sold, held, sellable and safety stock, which add up to the initial stock
 * (invariant I1). Segments slide when the numbers change (300 ms). Every segment is labelled in
 * the legend, so colour is never the only signal.
 */
export function StockBar({ totals }: { totals: Totals }) {
  const whole = Math.max(1, totals.initial);
  return (
    <div>
      <div
        role="img"
        aria-label={SEGMENTS.map((s) => `${s.label} ${totals[s.key]}`).join(', ')}
        className="flex h-4 w-full overflow-hidden rounded-full bg-surface-2"
      >
        {SEGMENTS.map((s) => (
          <motion.div
            key={s.key}
            className="h-full"
            style={{ background: s.colour }}
            initial={false}
            animate={{ width: `${(totals[s.key] / whole) * 100}%` }}
            transition={{ duration: DURATION.stockBar, ease: EASE }}
          />
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
        {SEGMENTS.map((s) => (
          <Legend
            key={s.key}
            label={s.label}
            colour={s.colour}
            value={totals[s.key]}
            initial={totals.initial}
          />
        ))}
      </div>
    </div>
  );
}
