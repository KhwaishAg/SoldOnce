import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, reserve } from '../helpers/app';
import { seedStock, stockInvariantProblems, stockOf, totalReserved } from '../helpers/stock';
import { ExpirySweeper } from '../../src/workers/expiry-sweeper';

/** Two API instances on one database, like the two replicas behind nginx. */
describe('concurrency across two app instances (real PostgreSQL)', () => {
  let db: TestDb;
  let r1: INestApplication;
  let r2: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    r1 = await createApp(db.url, { replicaId: 'R1', ttlSeconds: 1 });
    r2 = await createApp(db.url, { replicaId: 'R2', ttlSeconds: 1 });
  });
  afterAll(async () => {
    await r1?.close();
    await r2?.close();
    await db?.stop();
  });

  const apps = () => [r1, r2];
  const statuses = (results: Array<{ status: number }>) => results.map((r) => r.status);

  it('last-unit race: of two simultaneous requests, one gets 201 and one gets 409', async () => {
    for (let round = 0; round < 10; round++) {
      await seedStock(db.client, {
        nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
        rows: [{ sku: 'B', node: 'W1', initial: 1 }],
      });
      const results = await Promise.all([
        reserve(r1, [{ sku: 'B', quantity: 1 }], 'C-1'),
        reserve(r2, [{ sku: 'B', quantity: 1 }], 'C-2'),
      ]);
      expect(statuses(results).sort()).toEqual([201, 409]);
      const loser = results.find((r) => r.status === 409)!;
      expect(loser.body.error.code).toBe('OUT_OF_STOCK');
      expect((await stockOf(db.client, 'B', 'W1')).reserved).toBe(1);
      expect(await stockInvariantProblems(db.client)).toEqual([]);
    }
  }, 60000);

  it('100 requests for 10 units: exactly 10 are held', async () => {
    await seedStock(db.client, {
      nodes: [
        { id: 'N1', km: 5 },
        { id: 'N2', km: 10 },
        { id: 'N3', km: 20 },
      ],
      rows: [
        { sku: 'A', node: 'N1', initial: 3 },
        { sku: 'A', node: 'N2', initial: 3 },
        { sku: 'A', node: 'N3', initial: 4 },
      ],
    });
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        reserve(apps()[i % 2], [{ sku: 'A', quantity: 1 }], `C-${i}`),
      ),
    );
    const codes = statuses(results);
    expect(codes.filter((c) => c === 201)).toHaveLength(10);
    expect(codes.filter((c) => c === 409)).toHaveLength(90);
    expect(codes.every((c) => c === 201 || c === 409)).toBe(true);
    expect(await totalReserved(db.client, 'A')).toBe(10);
    const { rows } = await db.client.query(
      `SELECT count(*)::int AS n, COALESCE(sum(qty), 0)::int AS units
       FROM reservation_lines l JOIN reservations r ON r.id = l.reservation_id WHERE r.status = 'HELD'`,
    );
    expect(rows[0]).toEqual({ n: 10, units: 10 });
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  }, 60000);

  it('no false out-of-stock: when there is enough stock in total, every request is held', async () => {
    // 60 units over 6 nodes, 60 buyers of 1 unit at once. Many lose races on the nearest nodes,
    // but stock always remains somewhere, so none may be told OUT_OF_STOCK.
    await seedStock(db.client, {
      nodes: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `N${n}`, km: n * 5 })),
      rows: [1, 2, 3, 4, 5, 6].map((n) => ({ sku: 'H', node: `N${n}`, initial: 10 })),
    });
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        reserve(apps()[i % 2], [{ sku: 'H', quantity: 1 }], `C-${i}`),
      ),
    );
    expect(statuses(results).filter((c) => c !== 201)).toEqual([]);
    expect(await totalReserved(db.client, 'H')).toBe(60);
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  }, 60000);

  it('overlapping multi-SKU carts: no partial holds, no deadlock failures', async () => {
    await seedStock(db.client, {
      nodes: [
        { id: 'N1', km: 5 },
        { id: 'N2', km: 10 },
      ],
      rows: ['X', 'Y', 'Z'].flatMap((sku) => [
        { sku, node: 'N1', initial: 6 },
        { sku, node: 'N2', initial: 6 },
      ]),
    });
    const carts = [
      ['X', 'Y'],
      ['Y', 'X'],
      ['Y', 'Z'],
      ['Z', 'Y'],
      ['Z', 'X'],
      ['X', 'Z'],
      ['X', 'Y', 'Z'],
      ['Z', 'Y', 'X'],
    ];
    const results = await Promise.all(
      Array.from({ length: 80 }, (_, i) => {
        const items = carts[i % carts.length].map((sku) => ({ sku, quantity: 1 + (i % 2) }));
        return reserve(apps()[i % 2], items, `C-${i}`);
      }),
    );
    const codes = statuses(results);
    expect(codes.every((c) => c === 201 || c === 409)).toBe(true);
    expect(codes.filter((c) => c === 201).length).toBeGreaterThan(0);

    for (const res of results.filter((r) => r.status === 201)) {
      const { rows } = await db.client.query(
        `SELECT sku, sum(qty)::int AS qty FROM reservation_lines WHERE reservation_id = $1 GROUP BY sku`,
        [res.body.reservationId],
      );
      const held = Object.fromEntries(rows.map((r) => [r.sku, r.qty]));
      const wanted = Object.fromEntries(
        (res.body.items as Array<{ sku: string; quantity: number }>).map((i) => [
          i.sku,
          i.quantity,
        ]),
      );
      expect(held).toEqual(wanted);
    }
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  }, 60000);

  it('two sweepers, expired holds: each hold is released exactly once', async () => {
    await seedStock(db.client, {
      nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
      rows: [{ sku: 'A', node: 'W1', initial: 40 }],
    });
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const res = await reserve(apps()[i % 2], [{ sku: 'A', quantity: 2 }], `C-${i}`).expect(201);
      ids.push(res.body.reservationId);
    }
    expect(await totalReserved(db.client)).toBe(40);
    await new Promise((r) => setTimeout(r, 1500));
    await Promise.all([r1.get(ExpirySweeper).tick(), r2.get(ExpirySweeper).tick()]);
    expect(await totalReserved(db.client)).toBe(0);
    const { rows } = await db.client.query(
      `SELECT reference_id, count(*)::int AS releases FROM stock_ledger
       WHERE type = 'RELEASE' GROUP BY reference_id`,
    );
    expect(rows).toHaveLength(20);
    expect(rows.every((r) => r.releases === 1)).toBe(true);
    const { rows: states } = await db.client.query(
      `SELECT status, count(*)::int AS n FROM reservations GROUP BY status`,
    );
    expect(states).toEqual([{ status: 'EXPIRED', n: 20 }]);
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  }, 60000);
});
