import { rejects, startMigratedDb, TestDb } from '../helpers/db';

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const FK_VIOLATION = '23503';

describe('schema (real PostgreSQL, migrated from empty)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await startMigratedDb();
    await db.client.query(
      `INSERT INTO products (sku, name, price_minor) VALUES ('A', 'Shirt', 1000)`,
    );
    await db.client.query(
      `INSERT INTO nodes (id, type, lat, lng) VALUES ('S7', 'STORE', 12.9, 79.1)`,
    );
  });

  afterAll(async () => db?.stop());

  beforeEach(async () => {
    await db.client.query('TRUNCATE products, nodes, reservations, idempotency_records CASCADE');
    await db.client.query(
      `INSERT INTO products (sku, name, price_minor) VALUES ('A', 'Shirt', 1000)`,
    );
    await db.client.query(
      `INSERT INTO nodes (id, type, lat, lng) VALUES ('S7', 'STORE', 12.9, 79.1)`,
    );
  });

  const RES = '00000000-0000-0000-0000-000000000001';
  const ORD = '00000000-0000-0000-0000-0000000000a1';
  const seedStock = () =>
    db.client.query(
      `INSERT INTO inventory (sku, node_id, initial_qty, on_hand, reserved, sold, safety_stock)
       VALUES ('A', 'S7', 5, 5, 0, 0, 0)`,
    );
  const seedReservation = () =>
    db.client.query(
      `INSERT INTO reservations (id, customer_id, status, lat, lng, expires_at)
       VALUES ($1, 'C-1', 'HELD', 1, 1, now())`,
      [RES],
    );
  const seedOrder = async () => {
    await seedReservation();
    await db.client.query(
      `INSERT INTO orders (id, reservation_id, status, total_minor) VALUES ($1, $2, 'PAYMENT_PENDING', 100)`,
      [ORD, RES],
    );
  };

  it('creates every table from the SRS', async () => {
    const { rows } = await db.client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const names = rows.map((r) => r.table_name);
    for (const t of [
      'products',
      'nodes',
      'inventory',
      'reservations',
      'reservation_lines',
      'orders',
      'order_lines',
      'sagas',
      'saga_steps',
      'payments',
      'allocations',
      'allocation_runs',
      'idempotency_records',
      'stock_ledger',
    ]) {
      expect(names).toContain(t);
    }
  });

  it('indexes the lookups the saga does on every response point', async () => {
    const { rows } = await db.client.query(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'idempotency_records'`,
    );
    const defs = rows.map((r) => r.indexdef as string);
    expect(defs.some((d) => d.includes('(route, resource_id)'))).toBe(true);
  });

  describe('inventory constraints (I1 to I3)', () => {
    const insert = (
      initial: number,
      onHand: number,
      reserved: number,
      sold: number,
      safety: number,
    ) =>
      db.client.query(
        `INSERT INTO inventory (sku, node_id, initial_qty, on_hand, reserved, sold, safety_stock)
         VALUES ('A', 'S7', $1, $2, $3, $4, $5)`,
        [initial, onHand, reserved, sold, safety],
      );
    const reject = (...args: [number, number, number, number, number]) =>
      rejects(
        db.client,
        `INSERT INTO inventory (sku, node_id, initial_qty, on_hand, reserved, sold, safety_stock)
         VALUES ('A', 'S7', $1, $2, $3, $4, $5)`,
        args,
      );

    it('accepts a valid row', async () => {
      await insert(10, 10, 0, 0, 2);
    });

    it('rejects negative on_hand', async () => {
      expect(await reject(0, -1, 0, 1, 0)).toBe(CHECK_VIOLATION);
    });

    it('rejects negative reserved', async () => {
      expect(await reject(10, 10, -1, 1, 0)).toBe(CHECK_VIOLATION);
    });

    it('rejects negative sold', async () => {
      expect(await reject(10, 11, 0, -1, 0)).toBe(CHECK_VIOLATION);
    });

    it('rejects reserved above on_hand (I2)', async () => {
      expect(await reject(10, 5, 6, 5, 0)).toBe(CHECK_VIOLATION);
    });

    it('rejects stock that does not add up (I1)', async () => {
      expect(await reject(10, 8, 0, 1, 0)).toBe(CHECK_VIOLATION);
    });

    it('rejects free stock below safety stock (I3)', async () => {
      expect(await reject(3, 3, 2, 0, 2)).toBe(CHECK_VIOLATION);
    });

    it('lets one conditional hold take the sellable unit and refuses the next (3 units, safety 2)', async () => {
      await insert(3, 3, 0, 0, 2);
      const hold = `UPDATE inventory SET reserved = reserved + $1
                    WHERE sku = 'A' AND node_id = 'S7' AND on_hand - reserved - safety_stock >= $1`;
      expect((await db.client.query(hold, [1])).rowCount).toBe(1);
      expect((await db.client.query(hold, [1])).rowCount).toBe(0);
    });

    it('blocks a direct update that would oversell even without the condition', async () => {
      await insert(3, 3, 0, 0, 2);
      expect(
        await rejects(
          db.client,
          `UPDATE inventory SET reserved = reserved + 2 WHERE sku = 'A' AND node_id = 'S7'`,
        ),
      ).toBe(CHECK_VIOLATION);
    });
  });

  describe('other constraints', () => {
    it('rejects an unknown reservation status', async () => {
      expect(
        await rejects(
          db.client,
          `INSERT INTO reservations (id, customer_id, status, lat, lng, expires_at)
           VALUES (gen_random_uuid(), 'C-1', 'BOGUS', 1, 1, now())`,
        ),
      ).toBe(CHECK_VIOLATION);
    });

    it('rejects a reservation line with quantity 0', async () => {
      await seedStock();
      await seedReservation();
      expect(
        await rejects(
          db.client,
          `INSERT INTO reservation_lines (reservation_id, sku, node_id, qty) VALUES ($1, 'A', 'S7', 0)`,
          [RES],
        ),
      ).toBe(CHECK_VIOLATION);
    });

    it('rejects a reservation line for stock that does not exist', async () => {
      await seedReservation();
      expect(
        await rejects(
          db.client,
          `INSERT INTO reservation_lines (reservation_id, sku, node_id, qty) VALUES ($1, 'A', 'NOPE', 1)`,
          [RES],
        ),
      ).toBe(FK_VIOLATION);
    });

    it('rejects a second order for one reservation', async () => {
      await seedOrder();
      expect(
        await rejects(
          db.client,
          `INSERT INTO orders (id, reservation_id, status, total_minor)
           VALUES ('00000000-0000-0000-0000-0000000000a2', $1, 'PAYMENT_PENDING', 100)`,
          [RES],
        ),
      ).toBe(UNIQUE_VIOLATION);
    });

    it('rejects a duplicate payment reference', async () => {
      await seedOrder();
      const ins = `INSERT INTO payments (reference, order_id, status, amount_minor) VALUES ('ref-1', $1, 'PENDING', 100)`;
      await db.client.query(ins, [ORD]);
      expect(await rejects(db.client, ins, [ORD])).toBe(UNIQUE_VIOLATION);
    });

    it('rejects an invalid saga state', async () => {
      await seedOrder();
      expect(
        await rejects(db.client, `INSERT INTO sagas (order_id, state) VALUES ($1, 'WHATEVER')`, [
          ORD,
        ]),
      ).toBe(CHECK_VIOLATION);
    });

    it('rejects an over-long client id in idempotency records', async () => {
      expect(
        await rejects(
          db.client,
          `INSERT INTO idempotency_records (client_id, route, key, request_hash, status)
           VALUES ($1, 'POST /reservations', 'k1', 'h', 'IN_PROGRESS')`,
          ['x'.repeat(65)],
        ),
      ).toBe(CHECK_VIOLATION);
    });

    it('keeps the stock ledger append-only', async () => {
      await seedStock();
      await db.client.query(
        `INSERT INTO stock_ledger (sku, node_id, type, qty, reference_id) VALUES ('A', 'S7', 'SEED', 5, 'seed')`,
      );
      await expect(db.client.query(`UPDATE stock_ledger SET qty = 9`)).rejects.toThrow(
        /append-only/,
      );
      await expect(db.client.query(`DELETE FROM stock_ledger`)).rejects.toThrow(/append-only/);
    });

    it('rejects a SEED ledger row with a non-positive quantity', async () => {
      expect(
        await rejects(
          db.client,
          `INSERT INTO stock_ledger (sku, node_id, type, qty, reference_id) VALUES ('A', 'S7', 'SEED', 0, 'x')`,
        ),
      ).toBe(CHECK_VIOLATION);
    });
  });
});
