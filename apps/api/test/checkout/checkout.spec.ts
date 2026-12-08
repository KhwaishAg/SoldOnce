import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, customer, http, post, reserve } from '../helpers/app';
import { startMockPayment, MockPayment } from '../helpers/payment';
import { orderInvariantProblems } from '../helpers/orders';
import { seedStock, stockInvariantProblems, stockOf } from '../helpers/stock';
import { ExpirySweeper } from '../../src/workers/expiry-sweeper';

describe('checkout saga (real PostgreSQL, real mock provider, two app instances)', () => {
  let db: TestDb;
  let pay: MockPayment;
  let r1: INestApplication;
  let r2: INestApplication;
  /** Reservations from this instance expire after 1 s. */
  let short: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    pay = await startMockPayment();
    const common = { paymentUrl: pay.url, paymentTimeoutMs: 800 };
    r1 = await createApp(db.url, { ...common, replicaId: 'R1' });
    r2 = await createApp(db.url, { ...common, replicaId: 'R2' });
    short = await createApp(db.url, { ...common, replicaId: 'R3', ttlSeconds: 1 });
  });
  afterAll(async () => {
    await Promise.all([r1?.close(), r2?.close(), short?.close()]);
    await pay?.stop();
    await db?.stop();
  });

  beforeEach(async () => {
    await pay.reset();
    await pay.setMode('success');
    await seedStock(db.client, {
      nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
      rows: [
        { sku: 'A', node: 'W1', initial: 10 },
        { sku: 'B', node: 'W1', initial: 10 },
      ],
    });
  });

  afterEach(async () => {
    expect(await stockInvariantProblems(db.client)).toEqual([]);
    expect(await orderInvariantProblems(db.client, await pay.charges())).toEqual([]);
  });

  const checkout = (app: INestApplication, body: object, key: string = randomUUID()) =>
    post(app, '/api/v1/checkout', key).send(body);
  const held = async (app: INestApplication, qty = 3, sku = 'A') =>
    (await reserve(app, [{ sku, quantity: qty }]).expect(201)).body.reservationId as string;
  const steps = async (orderId: string) =>
    (await http(r1).get(`/api/v1/sagas/${orderId}`).expect(200)).body.steps.map(
      (s: { from: string; to: string }) => `${s.from}>${s.to}`,
    );
  const count = async (sql: string) => Number((await db.client.query(sql)).rows[0].n);

  describe('happy path', () => {
    it('reserve then checkout: charges once, sells the stock and confirms', async () => {
      const reservationId = await held(r1);
      const res = await checkout(r2, { reservationId }).expect(201);
      expect(res.body).toMatchObject({ reservationId, status: 'CONFIRMED', totalMinor: 3000 });
      const orderId = res.body.orderId;

      expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({
        onHand: 7,
        reserved: 0,
        sold: 3,
        initial: 10,
      });
      const order = (await http(r1).get(`/api/v1/orders/${orderId}`).expect(200)).body;
      expect(order).toMatchObject({
        status: 'CONFIRMED',
        lines: [{ sku: 'A', quantity: 3 }],
        payment: { status: 'CHARGED' },
        allocations: [{ sku: 'A', nodeId: 'W1', quantity: 3 }],
      });
      expect(order.allocations[0].distanceKm).toBeCloseTo(10, 1);
      expect((await http(r1).get(`/api/v1/reservations/${reservationId}`)).body.status).toBe(
        'CONSUMED',
      );
      expect(await steps(orderId)).toEqual([
        'STARTED>PAYMENT_PENDING',
        'PAYMENT_PENDING>PAID',
        'PAID>ALLOCATED',
        'ALLOCATED>CONFIRMED',
      ]);
      const charges = await pay.charges();
      expect(charges).toEqual([
        expect.objectContaining({
          reference: res.body.paymentReference,
          status: 'CHARGED',
          chargeCalls: 1,
        }),
      ]);
    });

    it('checkout with cart lines reserves first, under the one key', async () => {
      const res = await checkout(r1, {
        customerId: 'C-1',
        location: customer,
        items: [{ sku: 'B', quantity: 2 }],
      }).expect(201);
      expect(res.body.status).toBe('CONFIRMED');
      expect(await stockOf(db.client, 'B', 'W1')).toMatchObject({ sold: 2, reserved: 0 });
      expect(await count(`SELECT count(*) AS n FROM idempotency_records`)).toBe(1);
    });

    it('a replay returns the stored 201 and never charges again', async () => {
      const reservationId = await held(r1);
      const key = randomUUID();
      const first = await checkout(r1, { reservationId }, key).expect(201);
      const again = await checkout(r2, { reservationId }, key).expect(201);
      expect(again.body).toEqual(first.body);
      expect(again.headers['idempotency-replayed']).toBe('true');
      expect((await pay.charges())[0].chargeCalls).toBe(1);
    });
  });

  describe('failures before payment', () => {
    it('cart lines that are out of stock: 409 stored under the key, nothing held or ordered', async () => {
      const key = randomUUID();
      const body = { customerId: 'C-1', location: customer, items: [{ sku: 'A', quantity: 11 }] };
      const first = await checkout(r1, body, key).expect(409);
      expect(first.body.error.code).toBe('OUT_OF_STOCK');
      const replay = await checkout(r2, body, key).expect(409);
      expect(replay.body).toEqual(first.body);
      expect(await count(`SELECT count(*) AS n FROM orders`)).toBe(0);
      expect(await count(`SELECT count(*) AS n FROM reservations`)).toBe(0);
      expect(await pay.charges()).toEqual([]);
    });

    it('refuses an unknown, a released and an already checked-out reservation', async () => {
      const missing = await checkout(r1, {
        reservationId: '00000000-0000-0000-0000-000000000000',
      }).expect(404);
      expect(missing.body.error.code).toBe('RESERVATION_NOT_FOUND');

      const released = await held(r1);
      await post(r1, `/api/v1/reservations/${released}/release`).expect(200);
      expect((await checkout(r1, { reservationId: released }).expect(409)).body.error.code).toBe(
        'RESERVATION_NOT_HELD',
      );

      const used = await held(r1);
      await checkout(r1, { reservationId: used }).expect(201);
      expect((await checkout(r2, { reservationId: used }).expect(409)).body.error.code).toBe(
        'RESERVATION_NOT_HELD',
      );
    });

    it('refuses a hold that has expired, even before the sweeper has run', async () => {
      const reservationId = await held(short, 2);
      await new Promise((r) => setTimeout(r, 1300));
      const res = await checkout(r1, { reservationId }).expect(409);
      expect(res.body.error.code).toBe('RESERVATION_EXPIRED');
      expect(await pay.charges()).toEqual([]);
    });

    it.each([
      ['neither', {}],
      [
        'both',
        {
          reservationId: randomUUID(),
          customerId: 'C',
          location: customer,
          items: [{ sku: 'A', quantity: 1 }],
        },
      ],
      ['bad id', { reservationId: 'nope' }],
    ])('rejects an invalid body: %s', async (_n, body) => {
      expect((await checkout(r1, body).expect(400)).body.error.code).toBe('INVALID_REQUEST');
    });

    it('requires an Idempotency-Key', async () => {
      const res = await http(r1)
        .post('/api/v1/checkout')
        .send({ reservationId: randomUUID() })
        .expect(400);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });
  });

  describe('payment declined', () => {
    it('releases the stock to its prior level, allocates nothing, and stores 402', async () => {
      await pay.setMode('decline');
      const reservationId = await held(r1);
      const key = randomUUID();
      const res = await checkout(r1, { reservationId }, key).expect(402);
      expect(res.body.error.code).toBe('PAYMENT_DECLINED');
      const orderId = res.body.error.orderId;

      expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({
        onHand: 10,
        reserved: 0,
        sold: 0,
      });
      expect((await http(r1).get(`/api/v1/reservations/${reservationId}`)).body.status).toBe(
        'RELEASED',
      );
      const order = (await http(r1).get(`/api/v1/orders/${orderId}`)).body;
      expect(order).toMatchObject({
        status: 'PAYMENT_DECLINED',
        payment: { status: 'DECLINED' },
        allocations: [],
      });
      expect(await steps(orderId)).toEqual([
        'STARTED>PAYMENT_PENDING',
        'PAYMENT_PENDING>PAYMENT_DECLINED',
      ]);

      const replay = await checkout(r2, { reservationId }, key).expect(402);
      expect(replay.body).toEqual(res.body);
    });
  });

  describe('payment unknown', () => {
    it('keeps the stock held, confirms nothing, and answers 202 PAYMENT_UNKNOWN', async () => {
      await pay.setMode('timeout_after_charge');
      const reservationId = await held(r1);
      const res = await checkout(r1, { reservationId }).expect(202);
      expect(res.body).toEqual({ orderId: expect.any(String), status: 'PAYMENT_UNKNOWN' });
      expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ reserved: 3, sold: 0 });
      expect((await http(r1).get(`/api/v1/reservations/${reservationId}`)).body.status).toBe(
        'LOCKED',
      );
      expect((await http(r1).get(`/api/v1/orders/${res.body.orderId}`)).body.status).toBe(
        'PAYMENT_UNKNOWN',
      );
    });

    it('treats an unavailable provider as unknown too, not as a decline', async () => {
      await pay.setMode('unavailable');
      const reservationId = await held(r1);
      await checkout(r1, { reservationId }).expect(202);
      expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ reserved: 3, sold: 0 });
    });
  });

  describe('races', () => {
    it('expiry against checkout: exactly one wins, every time', async () => {
      const sweeper = short.get(ExpirySweeper);
      const outcomes = { checkout: 0, expiry: 0 };
      for (let round = 0; round < 10; round++) {
        await seedStock(db.client, {
          nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
          rows: [{ sku: 'A', node: 'W1', initial: 5 }],
        });
        const reservationId = await held(short, 1);
        await new Promise((r) => setTimeout(r, 960 + (round % 5) * 20)); // right around expiry
        const [res] = await Promise.all([checkout(r1, { reservationId }), sweeper.tick()]);
        const sales = await count(`SELECT count(*) AS n FROM stock_ledger WHERE type = 'SALE'`);
        const releases = await count(
          `SELECT count(*) AS n FROM stock_ledger WHERE type = 'RELEASE'`,
        );
        const status = (await http(r1).get(`/api/v1/reservations/${reservationId}`)).body.status;
        if (res.status === 201) {
          outcomes.checkout++;
          expect([status, sales, releases]).toEqual(['CONSUMED', 1, 0]);
        } else {
          outcomes.expiry++;
          expect(res.body.error.code).toBe('RESERVATION_EXPIRED');
          expect(sales).toBe(0);
          // the sweeper may not have reached it yet, but it was never sold and is not LOCKED
          expect(['EXPIRED', 'HELD']).toContain(status);
        }
        expect(await stockInvariantProblems(db.client)).toEqual([]);
      }
      expect(outcomes.checkout + outcomes.expiry).toBe(10);
    }, 60000);

    it('20 concurrent checkouts with one key make one order and one charge', async () => {
      await pay.setMode('success', { delayMs: 300 });
      const reservationId = await held(r1);
      const key = randomUUID();
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) => checkout(i % 2 ? r1 : r2, { reservationId }, key)),
      );
      expect(results.map((r) => r.status)).toEqual(Array(20).fill(201));
      expect(new Set(results.map((r) => r.body.orderId)).size).toBe(1);
      expect(await count(`SELECT count(*) AS n FROM orders`)).toBe(1);
      const charges = await pay.charges();
      expect(charges).toHaveLength(1);
      expect(charges[0].chargeCalls).toBe(1);
    }, 30000);

    it('a duplicate arriving while the first is still paying waits and gets the same answer', async () => {
      await pay.setMode('success', { delayMs: 600 }); // slow, but inside the 800 ms payment timeout
      const reservationId = await held(r1);
      const key = randomUUID();
      const first = checkout(r1, { reservationId }, key).then((r) => r);
      await new Promise((r) => setTimeout(r, 200));
      const second = await checkout(r2, { reservationId }, key);
      const a = await first;
      expect(a.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.body).toEqual(a.body);
      expect(second.headers['idempotency-replayed']).toBe('true');
    });

    it('different keys for one reservation: one order, the others 409 RESERVATION_NOT_HELD', async () => {
      const reservationId = await held(r1);
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => checkout(i % 2 ? r1 : r2, { reservationId })),
      );
      const codes = results.map((r) => r.status).sort();
      expect(codes).toEqual([201, ...Array(9).fill(409)]);
      expect(
        results
          .filter((r) => r.status === 409)
          .every((r) => r.body.error.code === 'RESERVATION_NOT_HELD'),
      ).toBe(true);
      expect(await count(`SELECT count(*) AS n FROM orders`)).toBe(1);
    });

    it('every order gets its own payment reference, charged at most once', async () => {
      const ids = await Promise.all([held(r1, 1), held(r1, 1), held(r2, 1)]);
      const results = await Promise.all(
        ids.map((reservationId, i) => checkout(i % 2 ? r1 : r2, { reservationId })),
      );
      const refs = results.map((r) => r.body.paymentReference);
      expect(new Set(refs).size).toBe(3);
      const charges = await pay.charges();
      expect(charges.map((c) => c.chargeCalls)).toEqual([1, 1, 1]);
    });
  });
});
