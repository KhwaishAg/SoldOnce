import { ApiError } from '../common/api-error';
import { Line } from './planner';

export interface CreateReservationInput {
  customerId: string;
  location: { lat: number; lng: number };
  items: Line[];
}

const MAX_ITEMS = 20;
const MAX_QUANTITY = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v: string) => UUID.test(v);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function finite(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw ApiError.invalid(`${name} must be a number between ${min} and ${max}`);
  }
  return v;
}

/** Checks a create-reservation body by hand and returns clean values. Throws INVALID_REQUEST. */
export function parseCreateReservation(body: unknown): CreateReservationInput {
  if (!isObject(body)) throw ApiError.invalid('body must be a JSON object');

  const { customerId, location, items } = body;
  if (typeof customerId !== 'string' || customerId.length < 1 || customerId.length > 64) {
    throw ApiError.invalid('customerId must be a string of 1 to 64 characters');
  }
  if (!isObject(location)) throw ApiError.invalid('location must be an object with lat and lng');
  const lat = finite(location.lat, 'location.lat', -90, 90);
  const lng = finite(location.lng, 'location.lng', -180, 180);

  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ITEMS) {
    throw ApiError.invalid(`items must be a list of 1 to ${MAX_ITEMS} lines`);
  }
  const seen = new Set<string>();
  const lines: Line[] = items.map((raw, i) => {
    if (!isObject(raw)) throw ApiError.invalid(`items[${i}] must be an object`);
    const { sku, quantity } = raw;
    if (typeof sku !== 'string' || sku.length < 1 || sku.length > 64) {
      throw ApiError.invalid(`items[${i}].sku must be a string of 1 to 64 characters`);
    }
    if (
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > MAX_QUANTITY
    ) {
      throw ApiError.invalid(
        `items[${i}].quantity must be a whole number from 1 to ${MAX_QUANTITY}`,
      );
    }
    if (seen.has(sku)) throw ApiError.invalid(`sku ${sku} appears more than once`);
    seen.add(sku);
    return { sku, quantity };
  });
  return { customerId, location: { lat, lng }, items: lines };
}
