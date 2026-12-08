import { FIXTURES, getFixture } from '../src/fixtures';

const EARTH_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;
function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}

describe('worked-example fixtures', () => {
  const distance = (name: string, nodeId: string) => {
    const f = getFixture(name);
    const n = f.nodes.find((x) => x.id === nodeId)!;
    return haversineKm(f.customer.lat, f.customer.lng, n.lat, n.lng);
  };
  const stock = (name: string, sku: string, nodeId: string) =>
    getFixture(name).inventory.find((r) => r.sku === sku && r.nodeId === nodeId);

  it('lists the four fixtures and rejects unknown names', () => {
    expect(Object.keys(FIXTURES).sort()).toEqual([
      'fewest-shipments',
      'hold-expiry',
      'last-unit',
      'safety-stock',
    ]);
    expect(() => getFixture('nope')).toThrow(/unknown fixture/);
  });

  it('hold-expiry: SKU A has 10 units at W1', () => {
    const row = stock('hold-expiry', 'A', 'W1')!;
    expect(row.initialQty - row.safetyStock).toBe(10);
  });

  it('last-unit: SKU B has exactly 1 sellable unit', () => {
    const rows = getFixture('last-unit').inventory.filter((r) => r.sku === 'B');
    expect(rows.reduce((s, r) => s + r.initialQty - r.safetyStock, 0)).toBe(1);
  });

  it('fewest-shipments: W1 (10 km) has A and B, S7 (5 km) has C, W2 (40 km) has all three', () => {
    expect(distance('fewest-shipments', 'W1')).toBeCloseTo(10, 1);
    expect(distance('fewest-shipments', 'S7')).toBeCloseTo(5, 1);
    expect(distance('fewest-shipments', 'W2')).toBeCloseTo(40, 1);
    const has = (sku: string, node: string) => stock('fewest-shipments', sku, node) !== undefined;
    expect(['A', 'B', 'C'].map((s) => has(s, 'W1'))).toEqual([true, true, false]);
    expect(['A', 'B', 'C'].map((s) => has(s, 'S7'))).toEqual([false, false, true]);
    expect(['A', 'B', 'C'].map((s) => has(s, 'W2'))).toEqual([true, true, true]);
  });

  it('safety-stock: S7 has 3 units of A with safety 2, so only 1 is sellable, and W1 can supply 2', () => {
    const s7 = stock('safety-stock', 'A', 'S7')!;
    expect([s7.initialQty, s7.safetyStock]).toEqual([3, 2]);
    const w1 = stock('safety-stock', 'A', 'W1')!;
    expect(w1.initialQty - w1.safetyStock).toBeGreaterThanOrEqual(2);
  });

  it('every fixture row is consistent: safety stock never above initial stock', () => {
    for (const f of Object.values(FIXTURES)) {
      for (const r of f.inventory) expect(r.initialQty).toBeGreaterThanOrEqual(r.safetyStock);
    }
  });
});
