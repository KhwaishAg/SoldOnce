import { generateDataset } from '../../data-generator/src/dataset';
import { Rng } from '../../data-generator/src/rng';

/**
 * The load plan: every request the load test will send, decided up front from a fixed seed.
 * k6 reads it, and the replay test later resends exactly the same key and body.
 */
export interface PlannedRequest {
  key: string;
  body: {
    customerId: string;
    location: { lat: number; lng: number };
    items: Array<{ sku: string; quantity: number }>;
  };
}

export interface LoadPlan {
  seed: number;
  /** Cart checkouts through POST /checkout. Some entries repeat an earlier key and body. */
  checkouts: PlannedRequest[];
  /** Reserve-then-release pairs for the reservation latency scenario; some carts are abandoned. */
  reservations: Array<PlannedRequest & { abandon: boolean }>;
  hotSkus: string[];
}

export function buildPlan(opts: {
  seed: number;
  checkouts: number;
  duplicateShare: number;
  reservations: number;
  abandonShare: number;
}): LoadPlan {
  const data = generateDataset(opts.seed);
  const rng = new Rng(opts.seed ^ 0x5eed);
  const skus = data.products.map((p) => p.sku);
  const hotSkus = skus.slice(0, 3); // a flash sale has a few SKUs everyone wants
  const cart = () => {
    const lines = new Map<string, number>();
    if (rng.next() < 0.3) lines.set(rng.pick(hotSkus), 1);
    const extra = rng.int(1, 2);
    for (let i = 0; i < extra; i++) lines.set(rng.pick(skus), rng.next() < 0.15 ? 2 : 1);
    return [...lines].map(([sku, quantity]) => ({ sku, quantity }));
  };
  const request = (prefix: string, i: number): PlannedRequest => {
    const c = data.customers[i % data.customers.length];
    return {
      key: `${prefix}-${opts.seed}-${i}`,
      body: { customerId: c.id, location: { lat: c.lat, lng: c.lng }, items: cart() },
    };
  };

  const checkouts: PlannedRequest[] = [];
  for (let i = 0; i < opts.checkouts; i++) {
    // A retry storm: some clients send the same checkout again with the same key.
    if (checkouts.length > 10 && rng.next() < opts.duplicateShare) {
      checkouts.push(checkouts[rng.int(0, checkouts.length - 1)]);
    } else {
      checkouts.push(request('co', i));
    }
  }
  const reservations = Array.from({ length: opts.reservations }, (_, i) => ({
    ...request('rs', i),
    abandon: rng.next() < opts.abandonShare,
  }));
  return { seed: opts.seed, checkouts, reservations, hotSkus };
}
