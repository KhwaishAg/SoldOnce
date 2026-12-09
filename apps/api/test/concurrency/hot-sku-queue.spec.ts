import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, reserve } from '../helpers/app';
import { seedStock, stockInvariantProblems, totalReserved } from '../helpers/stock';
import { metrics } from '../../src/observability/metrics';

const conflicts = (sku: string) => {
  const prefix = `soldonce_stock_update_conflicts_total{sku="${sku}"} `;
  const line = metrics
    .render()
    .split(/\r?\n/)
    .find((l) => l.startsWith(prefix));
  return line ? Number(line.slice(prefix.length)) : 0;
};

/** Level 3: with the per-SKU queue on, the same correctness holds, and requests stop racing. */
describe('hot-SKU queue across two app instances (real PostgreSQL)', () => {
  let db: TestDb;
  let r1: INestApplication;
  let r2: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    r1 = await createApp(db.url, { replicaId: 'R1', hotSkuQueue: true });
    r2 = await createApp(db.url, { replicaId: 'R2', hotSkuQueue: true });
  });
  afterAll(async () => {
    await Promise.all([r1?.close(), r2?.close()]);
    await db?.stop();
  });

  it('100 requests for 10 units: exactly 10 held, and no lost races', async () => {
    await seedStock(db.client, {
      nodes: [1, 2, 3].map((n) => ({ id: `N${n}`, km: n * 5 })),
      rows: [
        { sku: 'Q', node: 'N1', initial: 3 },
        { sku: 'Q', node: 'N2', initial: 3 },
        { sku: 'Q', node: 'N3', initial: 4 },
      ],
    });
    const before = conflicts('Q');
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        reserve(i % 2 ? r1 : r2, [{ sku: 'Q', quantity: 1 }], `C-${i}`),
      ),
    );
    const codes = results.map((r) => r.status);
    expect(codes.filter((c) => c === 201)).toHaveLength(10);
    expect(codes.filter((c) => c === 409)).toHaveLength(90);
    expect(await totalReserved(db.client, 'Q')).toBe(10);
    expect(conflicts('Q') - before).toBe(0); // queued, not raced
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  }, 60000);

  it('overlapping multi-SKU carts in both orders: no deadlock, no partial holds', async () => {
    await seedStock(db.client, {
      nodes: [{ id: 'N1', km: 5 }],
      rows: ['X', 'Y', 'Z'].map((sku) => ({ sku, node: 'N1', initial: 20 })),
    });
    const carts = [
      ['X', 'Y'],
      ['Y', 'X'],
      ['Z', 'X'],
      ['X', 'Y', 'Z'],
      ['Z', 'Y', 'X'],
    ];
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        reserve(
          i % 2 ? r1 : r2,
          carts[i % carts.length].map((sku) => ({ sku, quantity: 1 })),
          `C-${i}`,
        ),
      ),
    );
    expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  }, 60000);
});
