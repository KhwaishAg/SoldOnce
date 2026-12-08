import { Fixture, NodeRow, ProductRow } from './types';

// Fixtures put the customer at (0, 0) and every node on the equator, so a node's distance
// from the customer is simply its longitude converted from degrees to kilometres.
const KM_PER_DEGREE = (2 * Math.PI * 6371) / 360;
const atKm = (id: string, type: NodeRow['type'], km: number): NodeRow => ({
  id,
  type,
  lat: 0,
  lng: km / KM_PER_DEGREE,
});
const product = (sku: string, priceMinor = 1000): ProductRow => ({
  sku,
  name: `Item ${sku}`,
  priceMinor,
});
const CUSTOMER = { lat: 0, lng: 0 };

export const FIXTURES: Record<string, Fixture> = {
  'hold-expiry': {
    name: 'hold-expiry',
    description: 'SKU A at warehouse W1 has 10 units.',
    products: [product('A')],
    nodes: [atKm('W1', 'WAREHOUSE', 10)],
    inventory: [{ sku: 'A', nodeId: 'W1', initialQty: 10, safetyStock: 0 }],
    customer: CUSTOMER,
    expected:
      'Reserve 3, shopper leaves: 7 available and 3 reserved at once. After 5 minutes with no API call: 10 available and 0 reserved. Also the base data for the declined, unknown, replay and crash examples.',
  },
  'last-unit': {
    name: 'last-unit',
    description: 'SKU B has 1 unit left.',
    products: [product('B')],
    nodes: [atKm('W1', 'WAREHOUSE', 10)],
    inventory: [{ sku: 'B', nodeId: 'W1', initialQty: 1, safetyStock: 0 }],
    customer: CUSTOMER,
    expected:
      'Two shoppers on two replicas at once: exactly one 201, the other 409 OUT_OF_STOCK. Sold is 1, never 2.',
  },
  'fewest-shipments': {
    name: 'fewest-shipments',
    description: 'W1 (10 km) has A and B, store S7 (5 km) has C, W2 (40 km) has A, B and C.',
    products: [product('A'), product('B'), product('C')],
    nodes: [atKm('W1', 'WAREHOUSE', 10), atKm('S7', 'STORE', 5), atKm('W2', 'WAREHOUSE', 40)],
    inventory: [
      { sku: 'A', nodeId: 'W1', initialQty: 5, safetyStock: 0 },
      { sku: 'B', nodeId: 'W1', initialQty: 5, safetyStock: 0 },
      { sku: 'C', nodeId: 'S7', initialQty: 5, safetyStock: 0 },
      { sku: 'A', nodeId: 'W2', initialQty: 5, safetyStock: 0 },
      { sku: 'B', nodeId: 'W2', initialQty: 5, safetyStock: 0 },
      { sku: 'C', nodeId: 'W2', initialQty: 5, safetyStock: 0 },
    ],
    customer: CUSTOMER,
    expected:
      'Order 1 x A, 1 x B, 1 x C ships from W2 alone. Nearest-node-per-line (W1 + S7) is wrong.',
  },
  'safety-stock': {
    name: 'safety-stock',
    description: 'Store S7 has 3 units of A with safety stock 2. Warehouse W1 has 10.',
    products: [product('A')],
    nodes: [atKm('S7', 'STORE', 5), atKm('W1', 'WAREHOUSE', 10)],
    inventory: [
      { sku: 'A', nodeId: 'S7', initialQty: 3, safetyStock: 2 },
      { sku: 'A', nodeId: 'W1', initialQty: 10, safetyStock: 0 },
    ],
    customer: CUSTOMER,
    expected: 'Only 1 unit at S7 is sellable online. A request for 2 units must use W1.',
  },
};

export function getFixture(name: string): Fixture {
  const fixture = FIXTURES[name];
  if (!fixture) {
    throw new Error(`unknown fixture "${name}". Known: ${Object.keys(FIXTURES).join(', ')}`);
  }
  return fixture;
}
