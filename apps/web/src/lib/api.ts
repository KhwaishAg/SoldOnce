/** Read-only client for the API's dashboard endpoints. The UI never writes to the database. */

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function getJson<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { headers: { Accept: 'application/json' } });
  } catch {
    throw new ApiFailure(0, 'UNREACHABLE', 'The API could not be reached.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = body?.error;
    throw new ApiFailure(
      res.status,
      err?.code ?? `HTTP_${res.status}`,
      err?.message ?? res.statusText,
    );
  }
  return body as T;
}

export interface SagaSummary {
  state: string | null;
  leaseOwner: string | null;
  leaseUntil: string | null;
  attempts: number | null;
}

export interface OrderListItem {
  orderId: string;
  status: string;
  totalMinor: number;
  createdAt: string;
  reservationId: string;
  saga: SagaSummary;
}

export interface OrderList {
  items: OrderListItem[];
  counts: Record<string, number>;
  nextCursor: string | null;
}

export interface OrderDetail {
  orderId: string;
  reservationId: string;
  status: string;
  totalMinor: number;
  createdAt: string;
  lines: Array<{ sku: string; quantity: number }>;
  payment: { reference: string | null; status: string | null };
  allocations: Array<{ sku: string; nodeId: string; quantity: number; distanceKm: number }>;
}

export interface SagaStep {
  from: string | null;
  to: string;
  replica: string;
  at: string;
}

export interface SagaDetail extends SagaSummary {
  orderId: string;
  version: number;
  steps: SagaStep[];
}

export interface AllocationExplanation {
  algorithm: string;
  optimal: boolean;
  shipments: number;
  totalDistanceKm: number;
  selected: Array<{ node: string; reason: string }>;
  rejected: Array<{ nodes: string[]; reason: string }>;
  nodesExplored: number;
  durationMs: number;
}

export interface Summary {
  generatedAt: string;
  servedBy: string;
  stock: {
    initial: number;
    sold: number;
    held: number;
    safety: number;
    sellable: number;
    skus: number;
    nodes: number;
  };
  orders: Record<string, number>;
  unknownPayments: { open: number; needsReview: number };
  reservations: Record<string, number>;
  replicas: Array<{
    replica: string;
    startedAt: string;
    lastSeen: string;
    ageSeconds: number;
    alive: boolean;
  }>;
}

export interface Reports {
  files: string[];
  invariants: {
    writtenAt: string;
    content: {
      ok: boolean;
      settled: boolean;
      checkedAt: string;
      invariants: Array<{ id: string; name: string; ok: boolean; violations: number }>;
    };
  } | null;
  // The demo summary has many nested figures; screens read the few they show.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  demo: { writtenAt: string; content: any } | null;
  allocation: { writtenAt: string; content: { random: BenchSet; trap: BenchSet } } | null;
  hotSku?: { writtenAt: string; content: HotSkuReport } | null;
}

export interface PlanNode {
  id: string;
  type: string;
  lat: number;
  lng: number;
  distanceKm: number | null;
}

export interface AllocationWithPlaces extends AllocationExplanation {
  customer: { lat: number; lng: number } | null;
  nodes: PlanNode[];
}

export interface ReservationRow {
  reservationId: string;
  customerId: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  units: number;
  lines: number;
}

export interface ReservationList {
  now: string;
  items: ReservationRow[];
  counts: Record<string, number>;
  nextCursor: string | null;
}

export interface InventoryRow {
  sku: string;
  nodeId: string;
  initialQty: number;
  onHand: number;
  reserved: number;
  sold: number;
  safetyStock: number;
  free: number;
  sellable: number;
}

export interface LedgerEntry {
  id: number;
  type: string;
  qty: number;
  referenceId: string;
  at: string;
}

export type ActivityItem =
  | { kind: 'saga'; at: string; orderId: string; from: string | null; to: string; replica: string }
  | {
      kind: 'stock';
      at: string;
      referenceId: string;
      type: string;
      sku: string;
      nodeId: string;
      qty: number;
    };

export interface BenchSet {
  kind: 'random' | 'trap';
  cases: number;
  splitRate: Record<'perLineGreedy' | 'setCoverGreedy' | 'ours' | 'exhaustive', number>;
  avgShipments: Record<'perLineGreedy' | 'setCoverGreedy' | 'ours' | 'exhaustive', number>;
  oursFewerShipmentsThan: { perLineGreedy: number; setCoverGreedy: number };
  ours: {
    optimal: number;
    matchedExhaustiveWhenOptimal: number;
    avgSearchMs: number;
    maxSearchMs: number;
  };
}

/**
 * A write through the public API, exactly like any other client: every POST carries a fresh
 * Idempotency-Key, so a double click or a retry can never apply twice.
 */
export async function postJson<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
        'X-Client-Id': 'dashboard',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure(0, 'UNREACHABLE', 'The API could not be reached.');
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiFailure(
      res.status,
      json?.error?.code ?? `HTTP_${res.status}`,
      json?.error?.message ?? res.statusText,
    );
  }
  return json as T;
}

export interface HotSkuReport {
  summary: {
    off: { requestsPerSecond: number; p95Ms: number; conflicts: number };
    on: { requestsPerSecond: number; p95Ms: number; conflicts: number };
  };
  throughputGainPct: number;
  correct: boolean;
}
