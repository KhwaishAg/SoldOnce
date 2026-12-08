import { animate, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { DURATION, EASE } from './motion';

/**
 * A number that counts from its old value to its new one in 400 ms, only when it changes
 * (docs/UI.md 4). The first value, and every value under reduced motion, shows at once.
 */
export function useCountUp(value: number): number {
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    from.current = value;
    if (reduce || start === value) return;
    const controls = animate(start, value, {
      duration: DURATION.metric,
      ease: EASE,
      onUpdate: (v) => setShown(Math.round(v)),
    });
    return () => controls.stop();
  }, [value, reduce]);
  return reduce ? value : shown;
}
