import { Rng } from './rng';
import { CustomerRow, Dataset, InventoryRow, NodeRow, ProductRow } from './types';

export const SKU_COUNT = 50;
export const STORE_COUNT = 200;
export const SELLABLE_UNITS = 1200;
export const CUSTOMER_COUNT = 5000;

// Five hub cities (lat, lng). Stores are scattered around them.
const HUBS: ReadonlyArray<readonly [string, number, number]> = [
  ['W1', 12.97, 77.59],
  ['W2', 19.07, 72.88],
  ['W3', 28.61, 77.21],
  ['W4', 22.57, 88.36],
  ['W5', 17.38, 78.48],
];

const round = (n: number, digits = 5) => Number(n.toFixed(digits));

function makeNodes(rng: Rng): NodeRow[] {
  const nodes: NodeRow[] = HUBS.map(([id, lat, lng]) => ({ id, type: 'WAREHOUSE', lat, lng }));
  for (let i = 1; i <= STORE_COUNT; i++) {
    const [, lat, lng] = rng.pick(HUBS);
    nodes.push({
      id: `S${i}`,
      type: 'STORE',
      lat: round(lat + rng.float(-2.5, 2.5)),
      lng: round(lng + rng.float(-2.5, 2.5)),
    });
  }
  return nodes;
}

function makeProducts(rng: Rng): ProductRow[] {
  return Array.from({ length: SKU_COUNT }, (_, i) => ({
    sku: `SKU-${String(i + 1).padStart(3, '0')}`,
    name: `Flash sale item ${i + 1}`,
    priceMinor: rng.int(49, 999) * 10,
  }));
}

/** Splits `total` units into `parts` positive chunks. */
function splitUnits(rng: Rng, total: number, parts: number): number[] {
  const chunks = Array<number>(parts).fill(1);
  for (let left = total - parts; left > 0; left--) chunks[rng.int(0, parts - 1)] += 1;
  return chunks;
}

function makeInventory(rng: Rng, products: ProductRow[], nodes: NodeRow[]): InventoryRow[] {
  const perSku = SELLABLE_UNITS / SKU_COUNT;
  const rows: InventoryRow[] = [];
  for (const product of products) {
    const stocked = rng.sample(nodes, rng.int(6, 12));
    const chunks = splitUnits(rng, perSku, stocked.length);
    stocked.forEach((node, i) => {
      const safetyStock = node.type === 'WAREHOUSE' ? rng.int(2, 5) : rng.int(0, 2);
      rows.push({
        sku: product.sku,
        nodeId: node.id,
        initialQty: chunks[i] + safetyStock,
        safetyStock,
      });
    });
  }
  return rows;
}

function makeCustomers(rng: Rng): CustomerRow[] {
  return Array.from({ length: CUSTOMER_COUNT }, (_, i) => {
    const [, lat, lng] = rng.pick(HUBS);
    return {
      id: `C-${String(i + 1).padStart(4, '0')}`,
      lat: round(lat + rng.float(-3, 3)),
      lng: round(lng + rng.float(-3, 3)),
    };
  });
}

/** Builds the whole flash-sale dataset. The same seed always gives the same data. */
export function generateDataset(seed: number): Dataset {
  const rng = new Rng(seed);
  const nodes = makeNodes(rng);
  const products = makeProducts(rng);
  const inventory = makeInventory(rng, products, nodes);
  const customers = makeCustomers(rng);
  return { products, nodes, inventory, customers };
}
