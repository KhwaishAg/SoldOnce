import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, customer, http, reserve } from '../helpers/app';
import { seedStock, stockInvariantProblems, stockOf, totalReserved } from '../helpers/stock';

describe('reservations (real PostgreSQL)', () => {
  let db: TestDb;
  let app: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    app = await createApp(db.url, { ttlSeconds: 2, sweeper: true, sweepIntervalMs: 200 });
  });
  afterAll(async () => {
    await app?.close();
    await db?.stop();
  });

  beforeEach(async () => {
    await seedStock(db.client, {
      nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
      rows: [{ sku: 'A', node: 'W1', initial: 10 }],
    });
  });

  afterEach(async () => {
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  });

  it('holds stock at once: reserve 3 of 10 leaves 7 sellable and 3 reserved', async () => {
    const res = await reserve(app, [{ sku: 'A', quantity: 3 }]).expect(201);
    expect(res.body).toMatchObject({ status: 'HELD', items: [{ sku: 'A', quantity: 3 }] });
    expect(res.body.reservationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(res.body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ onHand: 10, reserved: 3 });
    const inv = await http(app).get('/api/v1/inventory?sku=A').expect(200);
    expect(inv.body.items[0]).toMatchObject({ reserved: 3, free: 7, sellable: 7 });
  });

  it('returns the stock without any API call once the hold expires', async () => {
    const res = await reserve(app, [{ sku: 'A', quantity: 3 }]).expect(201);
    expect(await totalReserved(db.client)).toBe(3);
    await new Promise((r) => setTimeout(r, 3500));
    expect(await totalReserved(db.client)).toBe(0);
    const got = await http(app).get(`/api/v1/reservations/${res.body.reservationId}`).expect(200);
    expect(got.body.status).toBe('EXPIRED');
    const { rows } = await db.client.query(
      `SELECT type, qty FROM stock_ledger WHERE reference_id = $1 ORDER BY id`,
      [res.body.reservationId],
    );
    expect(rows).toEqual([
      { type: 'HOLD', qty: 3 },
      { type: 'RELEASE', qty: 3 },
    ]);
  }, 20000);

  it('answers 409 OUT_OF_STOCK when there is not enough, and holds nothing', async () => {
    const res = await reserve(app, [{ sku: 'A', quantity: 11 }]).expect(409);
    expect(res.body.error).toMatchObject({ code: 'OUT_OF_STOCK' });
    expect(res.body.error.correlationId).toBeTruthy();
    expect(await totalReserved(db.client)).toBe(0);
  });

  it('is all or nothing: one short line means no line is held', async () => {
    await db.client.query(`INSERT INTO products (sku, name, price_minor) VALUES ('B', 'B', 1)`);
    await db.client.query(
      `INSERT INTO inventory (sku, node_id, initial_qty, on_hand, reserved, sold, safety_stock) VALUES ('B', 'W1', 1, 1, 0, 0, 0)`,
    );
    await reserve(app, [
      { sku: 'A', quantity: 2 },
      { sku: 'B', quantity: 2 },
    ]).expect(409);
    expect(await totalReserved(db.client)).toBe(0);
    const { rows } = await db.client.query(`SELECT count(*)::int AS n FROM reservations`);
    expect(rows[0].n).toBe(0);
  });

  it('rejects an unknown SKU with 404 SKU_NOT_FOUND', async () => {
    const res = await reserve(app, [{ sku: 'NOPE', quantity: 1 }]).expect(404);
    expect(res.body.error.code).toBe('SKU_NOT_FOUND');
  });

  it.each([
    ['no items', { customerId: 'C', location: customer, items: [] }],
    ['zero quantity', { customerId: 'C', location: customer, items: [{ sku: 'A', quantity: 0 }] }],
    [
      'fractional quantity',
      { customerId: 'C', location: customer, items: [{ sku: 'A', quantity: 1.5 }] },
    ],
    [
      'repeated sku',
      {
        customerId: 'C',
        location: customer,
        items: [
          { sku: 'A', quantity: 1 },
          { sku: 'A', quantity: 1 },
        ],
      },
    ],
    ['missing customer', { location: customer, items: [{ sku: 'A', quantity: 1 }] }],
    [
      'bad latitude',
      { customerId: 'C', location: { lat: 91, lng: 0 }, items: [{ sku: 'A', quantity: 1 }] },
    ],
    ['not an object', 'hello'],
  ])('rejects invalid input: %s', async (_name, body) => {
    const res = await http(app)
      .post('/api/v1/reservations')
      .send(body as object)
      .expect(400);
    expect(res.body.error.code).toBe('INVALID_REQUEST');
  });

  it('GET returns the hold, and 404 for an unknown or malformed id', async () => {
    const created = await reserve(app, [{ sku: 'A', quantity: 2 }]).expect(201);
    const got = await http(app)
      .get(`/api/v1/reservations/${created.body.reservationId}`)
      .expect(200);
    expect(got.body).toMatchObject({
      reservationId: created.body.reservationId,
      status: 'HELD',
      customerId: 'C-1',
      items: [{ sku: 'A', quantity: 2 }],
      holds: [{ sku: 'A', nodeId: 'W1', quantity: 2 }],
    });
    await http(app).get('/api/v1/reservations/00000000-0000-0000-0000-000000000000').expect(404);
    const bad = await http(app).get('/api/v1/reservations/not-a-uuid').expect(404);
    expect(bad.body.error.code).toBe('RESERVATION_NOT_FOUND');
  });

  it('release returns the stock once, and a second release is 409', async () => {
    const created = await reserve(app, [{ sku: 'A', quantity: 4 }]).expect(201);
    const id = created.body.reservationId;
    const first = await http(app).post(`/api/v1/reservations/${id}/release`).expect(200);
    expect(first.body).toEqual({ reservationId: id, status: 'RELEASED' });
    expect(await totalReserved(db.client)).toBe(0);
    const second = await http(app).post(`/api/v1/reservations/${id}/release`).expect(409);
    expect(second.body.error.code).toBe('RESERVATION_NOT_HELD');
    expect(await totalReserved(db.client)).toBe(0);
    await http(app)
      .post('/api/v1/reservations/00000000-0000-0000-0000-000000000000/release')
      .expect(404);
  });

  it('writes one HOLD ledger row per line, linked to the reservation', async () => {
    const created = await reserve(app, [{ sku: 'A', quantity: 2 }]).expect(201);
    const { rows } = await db.client.query(
      `SELECT type, qty, sku, node_id FROM stock_ledger WHERE reference_id = $1`,
      [created.body.reservationId],
    );
    expect(rows).toEqual([{ type: 'HOLD', qty: 2, sku: 'A', node_id: 'W1' }]);
  });
});

describe('safety stock boundary (real PostgreSQL)', () => {
  let db: TestDb;
  let app: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    app = await createApp(db.url);
  });
  afterAll(async () => {
    await app?.close();
    await db?.stop();
  });

  beforeEach(async () => {
    await seedStock(db.client, {
      nodes: [
        { id: 'S7', km: 5 },
        { id: 'W1', type: 'WAREHOUSE', km: 10 },
      ],
      rows: [
        { sku: 'A', node: 'S7', initial: 3, safety: 2 },
        { sku: 'A', node: 'W1', initial: 10 },
      ],
    });
  });

  it('S7 has 3 units with safety 2: a request for 2 must use W1', async () => {
    const res = await reserve(app, [{ sku: 'A', quantity: 2 }]).expect(201);
    const got = await http(app).get(`/api/v1/reservations/${res.body.reservationId}`).expect(200);
    expect(got.body.holds).toEqual([{ sku: 'A', nodeId: 'W1', quantity: 2 }]);
    expect((await stockOf(db.client, 'A', 'S7')).reserved).toBe(0);
  });

  it('S7 can sell exactly 1: the nearest node serves the first unit, then it is exhausted', async () => {
    const first = await reserve(app, [{ sku: 'A', quantity: 1 }]).expect(201);
    const firstHolds = (await http(app).get(`/api/v1/reservations/${first.body.reservationId}`))
      .body.holds;
    expect(firstHolds).toEqual([{ sku: 'A', nodeId: 'S7', quantity: 1 }]);
    const second = await reserve(app, [{ sku: 'A', quantity: 1 }]).expect(201);
    const secondHolds = (await http(app).get(`/api/v1/reservations/${second.body.reservationId}`))
      .body.holds;
    expect(secondHolds).toEqual([{ sku: 'A', nodeId: 'W1', quantity: 1 }]);
    expect((await stockOf(db.client, 'A', 'S7')).reserved).toBe(1);
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  });

  it('never dips into safety stock, even when asked for everything', async () => {
    await reserve(app, [{ sku: 'A', quantity: 11 }]).expect(201); // 1 at S7 + 10 at W1
    await reserve(app, [{ sku: 'A', quantity: 1 }]).expect(409);
    const s7 = await stockOf(db.client, 'A', 'S7');
    expect(s7.onHand - s7.reserved).toBe(2);
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  });
});
