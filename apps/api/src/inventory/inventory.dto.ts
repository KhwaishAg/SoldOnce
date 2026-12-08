import { ApiError } from '../common/api-error';

export interface InventoryQuery {
  sku?: string;
  nodeId?: string;
  limit: number;
  offset: number;
}

export interface AdjustmentInput {
  sku: string;
  nodeId: string;
  delta: number;
}

const MAX_LIMIT = 1000;
const MAX_DELTA = 100000;

function boundedInt(
  raw: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw ApiError.invalid(`${name} must be a whole number from ${min} to ${max}`);
  }
  return n;
}

export function parseInventoryQuery(query: Record<string, unknown>): InventoryQuery {
  const text = (v: unknown, name: string) => {
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || v.length < 1 || v.length > 64)
      throw ApiError.invalid(`${name} is not valid`);
    return v;
  };
  return {
    sku: text(query.sku, 'sku'),
    nodeId: text(query.nodeId, 'nodeId'),
    limit: boundedInt(query.limit, 'limit', 200, 1, MAX_LIMIT),
    offset: boundedInt(query.offset, 'offset', 0, 0, 1_000_000),
  };
}

export function parseAdjustment(body: unknown): AdjustmentInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw ApiError.invalid('body must be a JSON object');
  }
  const { sku, nodeId, delta } = body as Record<string, unknown>;
  if (typeof sku !== 'string' || sku.length < 1 || sku.length > 64)
    throw ApiError.invalid('sku is required');
  if (typeof nodeId !== 'string' || nodeId.length < 1 || nodeId.length > 64) {
    throw ApiError.invalid('nodeId is required');
  }
  if (
    typeof delta !== 'number' ||
    !Number.isInteger(delta) ||
    delta === 0 ||
    Math.abs(delta) > MAX_DELTA
  ) {
    throw ApiError.invalid(`delta must be a non-zero whole number up to ${MAX_DELTA} either way`);
  }
  return { sku, nodeId, delta };
}
