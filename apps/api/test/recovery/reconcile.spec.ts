import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, http, post, reserve } from '../helpers/app';
import { startMockPayment, MockPayment } from '../helpers/payment';
import { i8Problems, orderInvariantProblems } from '../helpers/orders';
import { sagaSteps, waitForSaga } from '../helpers/saga';
import { seedStock, stockInvariantProblems, stockOf } from '../helpers/stock';

/**
 * FR-7: an unknown payment is never guessed. `front` takes checkouts and runs no worker; the two
 * worker instances reconcile by asking the provider, with a 1 s grace period and 3 tries before
 * NEEDS_REVIEW.
 */
describe('reconciliation of unknown payments (real PostgreSQL, real mock provider)', () => {
  let db: TestDb;
  let pay: MockPayment;
  let front: INestApplication;
  let w1: INestApplication;
  let w2: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    pay = await startMockPayment();
    const common = { paymentUrl: pay.url, paymentTimeoutMs: 500, leaseSeconds: 5 };
    front = await createApp(db.url, { ...common, replicaId: 'R1' });
    w1 = await createApp(db.url, { ...common, replicaId: 'W1', recovery: true });
    w2 = await createApp(db.url, { ...common, replicaId: 'W2', recovery: true });
  });
  afterAll(async () => {
    await Promise.all([front?.close(), w1?.close(), w2?.close()]);
    await pay?.stop();
    await db?.stop();
  });

  beforeEach(async () => {
    await pay.reset();
    await pay.setMode('success');
    await seedStock(db.client, {
      nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
      rows: [{ sku: 'A', node: 'W1', initial: 20 }],
    });
  });

  afterEach(async () => {
    const charges = await pay.charges();
    expect(await stockInvariantProblems(db.client)).toEqual([]);
    expect(await orderInvariantProblems(db.client, charges)).toEqual([]);
    expect(await i8Problems(db.client, charges)).toEqual([]);
  });

  /** Reserves and checks out with the provider in `mode`; expects 202 PAYMENT_UNKNOWN. */
  async function unknownCheckout(mode: string, extra: object = {}, qty = 3) {
    await pay.setMode(mode, extra);
    const reservationId = (await reserve(front, [{ sku: 'A', quantity: qty }]).expect(201)).body
      .reservationId;
    const key = randomUUID();
    const res = await post(front, '/api/v1/checkout', key).send({ reservationId }).expect(202);
    expect(res.body.status).toBe('PAYMENT_UNKNOWN');
    return { orderId: res.body.orderId as string, key, reservationId };
  }

  it('timeout but charged: queries, finds the charge, and confirms', async () => {
    const { orderId, key, reservationId } = await unknownCheckout('timeout_after_charge');
    await pay.setMode('success');
    expect(await waitForSaga(db.client, orderId, ['CONFIRMED', 'FAILED'])).toBe('CONFIRMED');
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ sold: 3, reserved: 0 });
    expect(await sagaSteps(db.client, orderId)).toEqual([
      'STARTED>PAYMENT_PENDING',
      'PAYMENT_PENDING>PAYMENT_UNKNOWN',
      'PAYMENT_UNKNOWN>PAID',
      'PAID>ALLOCATED',
      'ALLOCATED>CONFIRMED',
    ]);
    // A replayed 202 stays 202; the final result is read from the order endpoint.
    await post(front, '/api/v1/checkout', key).send({ reservationId }).expect(202);
    expect((await http(front).get(`/api/v1/orders/${orderId}`)).body.status).toBe('CONFIRMED');
    expect((await pay.charges()).map((c) => [c.status, c.chargeCalls])).toEqual([['CHARGED', 1]]);
  });

  it('timeout and not charged: after the grace period it voids, then releases the stock', async () => {
    const { orderId } = await unknownCheckout('timeout_before_charge');
    await pay.setMode('success'); // the provider is fine now; the charge simply never happened
    expect(await waitForSaga(db.client, orderId, ['CONFIRMED', 'FAILED'])).toBe('FAILED');
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ onHand: 20, reserved: 0, sold: 0 });
    expect(await sagaSteps(db.client, orderId)).toEqual([
      'STARTED>PAYMENT_PENDING',
      'PAYMENT_PENDING>PAYMENT_UNKNOWN',
      'PAYMENT_UNKNOWN>COMPENSATING',
      'COMPENSATING>FAILED',
    ]);
    expect((await pay.charges()).map((c) => c.status)).toEqual(['VOIDED']);
    expect((await http(front).get(`/api/v1/orders/${orderId}`)).body.payment.status).toBe('VOIDED');
  });

  it('late charge that lands before the grace period ends: confirmed', async () => {
    const { orderId } = await unknownCheckout('late_charge', { lateChargeMs: 200 });
    expect(await waitForSaga(db.client, orderId, ['CONFIRMED', 'FAILED'])).toBe('CONFIRMED');
    expect((await pay.charges()).map((c) => c.status)).toEqual(['CHARGED']);
  });

  it('late charge that would land after the void: the void wins and the card is never charged', async () => {
    const { orderId } = await unknownCheckout('late_charge', { lateChargeMs: 3000 });
    expect(await waitForSaga(db.client, orderId, ['CONFIRMED', 'FAILED'])).toBe('FAILED');
    await new Promise((r) => setTimeout(r, 3000)); // let the late charge try to land
    expect((await pay.charges()).map((c) => c.status)).toEqual(['VOIDED']);
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ reserved: 0, sold: 0 });
  }, 30000);

  it('provider unavailable for long: NEEDS_REVIEW with the stock still held, then resolves when it returns', async () => {
    const { orderId } = await unknownCheckout('unavailable');
    expect(await waitForSaga(db.client, orderId, ['NEEDS_REVIEW'])).toBe('NEEDS_REVIEW');
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ reserved: 3, sold: 0 });
    await pay.setMode('success'); // back, and it never charged
    expect(await waitForSaga(db.client, orderId, ['CONFIRMED', 'FAILED'])).toBe('FAILED');
    expect(await sagaSteps(db.client, orderId)).toEqual([
      'STARTED>PAYMENT_PENDING',
      'PAYMENT_PENDING>PAYMENT_UNKNOWN',
      'PAYMENT_UNKNOWN>NEEDS_REVIEW',
      'NEEDS_REVIEW>COMPENSATING',
      'COMPENSATING>FAILED',
    ]);
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ reserved: 0, sold: 0 });
  }, 30000);

  it('charged, then the provider goes away: NEEDS_REVIEW, then confirmed when it is back', async () => {
    const { orderId } = await unknownCheckout('timeout_after_charge');
    await pay.setMode('unavailable');
    expect(await waitForSaga(db.client, orderId, ['NEEDS_REVIEW'])).toBe('NEEDS_REVIEW');
    await pay.setMode('success');
    expect(await waitForSaga(db.client, orderId, ['CONFIRMED', 'FAILED'])).toBe('CONFIRMED');
    expect(await sagaSteps(db.client, orderId)).toContain('NEEDS_REVIEW>PAID');
  }, 30000);

  it('compensation after a real charge: refunds first, then releases the stock, once', async () => {
    // Stop the workers from finishing it normally: a charged payment that must be undone.
    await pay.setMode('timeout_after_charge');
    const reservationId = (await reserve(front, [{ sku: 'A', quantity: 3 }]).expect(201)).body
      .reservationId;
    await db.client.query(`UPDATE sagas SET next_run_at = now() + interval '1 hour'`); // park new sagas
    const res = await post(front, '/api/v1/checkout').send({ reservationId }).expect(202);
    const orderId = res.body.orderId;
    await db.client.query(
      `UPDATE sagas SET next_run_at = now() + interval '1 hour' WHERE order_id = $1`,
      [orderId],
    );
    // A permanent failure after the charge was decided: the saga is compensating, payment CHARGED.
    await db.client.query(
      `UPDATE sagas SET state = 'COMPENSATING', version = version + 1, next_run_at = now() WHERE order_id = $1`,
      [orderId],
    );
    await db.client.query(`UPDATE payments SET status = 'CHARGED' WHERE order_id = $1`, [orderId]);
    await db.client.query(`UPDATE orders SET status = 'COMPENSATING' WHERE id = $1`, [orderId]);
    await pay.setMode('success');

    expect(await waitForSaga(db.client, orderId, ['FAILED'])).toBe('FAILED');
    expect((await pay.charges()).map((c) => c.status)).toEqual(['REFUNDED']);
    expect((await http(front).get(`/api/v1/orders/${orderId}`)).body).toMatchObject({
      status: 'FAILED',
      payment: { status: 'REFUNDED' },
    });
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ reserved: 0, sold: 0, onHand: 20 });
  });

  it('two workers and many unknown payments: each is settled exactly once', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i++)
      ids.push((await unknownCheckout('timeout_after_charge', {}, 1)).orderId);
    await pay.setMode('success');
    for (const id of ids)
      expect(await waitForSaga(db.client, id, ['CONFIRMED', 'FAILED'])).toBe('CONFIRMED');
    const { rows } = await db.client.query(
      `SELECT order_id, count(*)::int AS n FROM saga_steps WHERE to_state = 'CONFIRMED' GROUP BY order_id`,
    );
    expect(rows).toHaveLength(8);
    expect(rows.every((r) => r.n === 1)).toBe(true);
    expect((await stockOf(db.client, 'A', 'W1')).sold).toBe(8);
    expect((await pay.charges()).every((c) => c.chargeCalls === 1)).toBe(true);
  }, 60000);
});
