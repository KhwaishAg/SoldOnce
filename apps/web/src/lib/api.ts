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
  demo: { writtenAt: string; content: { ok: boolean; ranAt: string } } | null;
}
