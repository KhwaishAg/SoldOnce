/**
 * The mock payment provider's rules, without any HTTP. Every operation is idempotent by reference:
 * a reference is charged at most once, and a voided reference can never be charged.
 */

export type ChargeStatus = 'CHARGED' | 'DECLINED' | 'VOIDED' | 'REFUNDED';

export type Mode =
  | 'random' // 80% success, 15% decline, 5% timeout (charged or not, half each)
  | 'success'
  | 'decline'
  | 'timeout_after_charge' // charges, then answers too late
  | 'timeout_before_charge' // answers too late and never charges
  | 'late_charge' // answers too late, then charges a little later still
  | 'unavailable'; // 503 at once, charges nothing

export const MODES: readonly Mode[] = [
  'random',
  'success',
  'decline',
  'timeout_after_charge',
  'timeout_before_charge',
  'late_charge',
  'unavailable',
];

export interface ChargeRecord {
  reference: string;
  status: ChargeStatus;
  amountMinor: number;
  /** How many charge calls arrived for this reference. Only the first can charge. */
  chargeCalls: number;
  updatedAt: string;
}

/** What the HTTP layer should do with a charge call. */
export type ChargeDecision =
  | { kind: 'answer'; status: ChargeStatus }
  | { kind: 'unavailable' }
  | { kind: 'hang'; chargeAfterMs: number | null }; // never answer in time; maybe charge later

/** Seeded PRNG (mulberry32), so random mode is reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Provider {
  private readonly records = new Map<string, ChargeRecord>();
  private readonly random: () => number;
  mode: Mode = 'random';
  /** How long a late charge waits before it lands. */
  lateChargeMs = 3000;
  /** Extra delay before any normal answer, to make a slow but successful provider. */
  delayMs = 0;

  constructor(seed = 20261208) {
    this.random = rng(seed);
  }

  /** Decides a charge. A reference that already has an outcome keeps it. */
  charge(reference: string, amountMinor: number): ChargeDecision {
    const existing = this.records.get(reference);
    if (existing) {
      existing.chargeCalls += 1;
      return { kind: 'answer', status: existing.status };
    }
    const mode = this.mode === 'random' ? this.pickRandom() : this.mode;
    switch (mode) {
      case 'success':
        this.set(reference, 'CHARGED', amountMinor);
        return { kind: 'answer', status: 'CHARGED' };
      case 'decline':
        this.set(reference, 'DECLINED', amountMinor);
        return { kind: 'answer', status: 'DECLINED' };
      case 'timeout_after_charge':
        this.set(reference, 'CHARGED', amountMinor);
        return { kind: 'hang', chargeAfterMs: null };
      case 'timeout_before_charge':
        return { kind: 'hang', chargeAfterMs: null };
      case 'late_charge':
        return { kind: 'hang', chargeAfterMs: this.lateChargeMs };
      case 'unavailable':
      default:
        return { kind: 'unavailable' };
    }
  }

  /** The late half of late_charge. Does nothing if the reference was voided meanwhile. */
  landLateCharge(reference: string, amountMinor: number): void {
    if (!this.records.has(reference)) this.set(reference, 'CHARGED', amountMinor);
  }

  query(reference: string): ChargeRecord | null {
    return this.records.get(reference) ?? null;
  }

  /**
   * Voids a reference that was not charged, so it can never be charged afterwards.
   * A charged reference cannot be voided; it stays CHARGED and must be refunded.
   */
  void(reference: string): ChargeStatus {
    const existing = this.records.get(reference);
    if (existing) return existing.status;
    this.set(reference, 'VOIDED', 0);
    return 'VOIDED';
  }

  /** Refunds a charged reference once. Anything else is returned unchanged. */
  refund(reference: string): ChargeStatus | null {
    const existing = this.records.get(reference);
    if (!existing) return null;
    if (existing.status === 'CHARGED') {
      existing.status = 'REFUNDED';
      existing.updatedAt = new Date().toISOString();
    }
    return existing.status;
  }

  all(): ChargeRecord[] {
    return [...this.records.values()];
  }

  reset(): void {
    this.records.clear();
  }

  private pickRandom(): Mode {
    const r = this.random();
    if (r < 0.8) return 'success';
    if (r < 0.95) return 'decline';
    return r < 0.975 ? 'timeout_after_charge' : 'timeout_before_charge';
  }

  private set(reference: string, status: ChargeStatus, amountMinor: number) {
    this.records.set(reference, {
      reference,
      status,
      amountMinor,
      chargeCalls: 1,
      updatedAt: new Date().toISOString(),
    });
  }
}
