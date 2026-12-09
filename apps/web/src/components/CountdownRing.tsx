import { useEffect, useState } from 'react';

/** The current time, corrected to the server clock, updated every second. */
export function useServerNow(offsetMs: number): number {
  const [now, setNow] = useState(() => Date.now() + offsetMs);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + offsetMs), 1000);
    return () => clearInterval(t);
  }, [offsetMs]);
  return now;
}

const R = 9;
const C = 2 * Math.PI * R;

/**
 * Time left on a hold: a ring that thins as the hold runs down, in the warning colour under
 * 60 s, with the seconds written next to it so colour is never the only signal.
 */
export function CountdownRing({
  createdAt,
  expiresAt,
  now,
}: {
  createdAt: string;
  expiresAt: string;
  now: number;
}) {
  const end = Date.parse(expiresAt);
  const total = Math.max(1, end - Date.parse(createdAt));
  const left = Math.max(0, end - now);
  const fraction = left / total;
  const seconds = Math.ceil(left / 1000);
  const warn = seconds < 60;
  const colour = warn ? 'var(--warning)' : 'var(--info)';
  const label =
    seconds === 0
      ? 'expiring'
      : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <span
      className="inline-flex items-center gap-2"
      aria-label={seconds === 0 ? 'Expiring now' : `${seconds} seconds left`}
    >
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
        <circle cx="11" cy="11" r={R} fill="none" stroke="var(--border)" strokeWidth="2.5" />
        <circle
          cx="11"
          cy="11"
          r={R}
          fill="none"
          stroke={colour}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={C}
          strokeDashoffset={C * (1 - fraction)}
          transform="rotate(-90 11 11)"
          style={{ transition: 'stroke-dashoffset 1s linear, stroke 300ms' }}
        />
      </svg>
      <span className={`num text-xs ${warn ? 'text-warning' : 'text-muted'}`}>{label}</span>
    </span>
  );
}
