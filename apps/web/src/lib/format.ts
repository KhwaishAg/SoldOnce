/** Money is stored in minor units; show it with two decimals and no invented currency. */
export const money = (minor: number) => (minor / 100).toFixed(2);

export const shortId = (id: string) => id.slice(0, 8);

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour12: false });

export const TERMINAL = new Set(['CONFIRMED', 'PAYMENT_DECLINED', 'FAILED']);
