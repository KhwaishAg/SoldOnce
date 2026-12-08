import { generateDataset } from '../src/dataset';

describe('generateDataset', () => {
  const data = generateDataset(20261208);

  it('is identical for the same seed and different for another seed', () => {
    expect(generateDataset(20261208)).toEqual(data);
    expect(generateDataset(1).inventory).not.toEqual(data.inventory);
  });

  it('has 5 warehouses, 200 stores and 50 SKUs', () => {
    expect(data.nodes.filter((n) => n.type === 'WAREHOUSE')).toHaveLength(5);
    expect(data.nodes.filter((n) => n.type === 'STORE')).toHaveLength(200);
    expect(data.products).toHaveLength(50);
    expect(new Set(data.nodes.map((n) => n.id)).size).toBe(205);
  });

  it('has exactly 1200 sellable units: stock minus safety stock', () => {
    const sellable = data.inventory.reduce((sum, r) => sum + r.initialQty - r.safetyStock, 0);
    expect(sellable).toBe(1200);
  });

  it('never has safety stock above initial stock, and every SKU is sellable somewhere', () => {
    for (const row of data.inventory) {
      expect(row.safetyStock).toBeGreaterThanOrEqual(0);
      expect(row.initialQty).toBeGreaterThan(row.safetyStock);
    }
    for (const p of data.products) {
      const rows = data.inventory.filter((r) => r.sku === p.sku);
      expect(rows.length).toBeGreaterThan(0);
    }
  });

  it('has one row per (sku, node) and only known skus and nodes', () => {
    const keys = data.inventory.map((r) => `${r.sku}|${r.nodeId}`);
    expect(new Set(keys).size).toBe(keys.length);
    const skus = new Set(data.products.map((p) => p.sku));
    const nodes = new Set(data.nodes.map((n) => n.id));
    for (const r of data.inventory) {
      expect(skus.has(r.sku)).toBe(true);
      expect(nodes.has(r.nodeId)).toBe(true);
    }
  });

  it('spreads SKUs over several nodes so allocation has real choices', () => {
    for (const p of data.products) {
      expect(data.inventory.filter((r) => r.sku === p.sku).length).toBeGreaterThanOrEqual(6);
    }
  });

  it('has 5000 customers with valid coordinates', () => {
    expect(data.customers).toHaveLength(5000);
    for (const c of data.customers) {
      expect(c.lat).toBeGreaterThanOrEqual(-90);
      expect(c.lat).toBeLessThanOrEqual(90);
      expect(c.lng).toBeGreaterThanOrEqual(-180);
      expect(c.lng).toBeLessThanOrEqual(180);
    }
  });
});
