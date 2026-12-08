import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, post, reserve } from '../helpers/app';
import { startMockPayment, MockPayment } from '../helpers/payment';
import { i8Problems, orderInvariantProblems } from '../helpers/orders';
import { waitForSaga } from '../helpers/saga';
import { seedStock, stockInvariantProblems, stockOf } from '../helpers/stock';

/**
 * A replica that stalls past its lease (a long GC pause, a slow network) must not write once
 * another worker has taken the saga over. The version check makes its late writes change nothing.
 */
describe('a stale worker cannot write (real PostgreSQL)', () => {
  let db: TestDb;
  let pay: MockPayment;
  let slow: INestApplication;
  let worker: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    pay = await startMockPayment();
    // On purpose the payment timeout here is longer than the lease, to make this replica go stale.
    slow = await createApp(db.url, {
      paymentUrl: pay.url,
      replicaId: 'SLOW',
      leaseSeconds: 1,
      paymentTimeoutMs: 4000,
    });
    worker = await createApp(db.url, {
      paymentUrl: pay.url,
      replicaId: 'W',
      recovery: true,
      leaseSeconds: 5,
    });
  });
  afterAll(async () => {
    await Promise.all([slow?.close(), worker?.close()]);
    await pay?.stop();
    await db?.stop();
  });

  it('the worker finishes the saga; the stale replica changes nothing when it wakes up', async () => {
    await seedStock(db.client, {
      nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
      rows: [{ sku: 'A', node: 'W1', initial: 5 }],
    });
    await pay.setMode('success', { delayMs: 2500 }); // charges at once, answers after 2.5 s
    const reservationId = (await reserve(slow, [{ sku: 'A', quantity: 2 }]).expect(201)).body
      .reservationId;

    const key = randomUUID();
    const res = await post(slow, '/api/v1/checkout', key).send({ reservationId });
    // The slow replica lost its lease, so it answers with whatever response is stored under the
    // key: the worker's 201 if the worker got there first, else the 202 the replica stored itself.
    expect([201, 202]).toContain(res.status);
    const orderId = res.body.orderId;
    expect(await waitForSaga(db.client, orderId, ['CONFIRMED', 'FAILED'])).toBe('CONFIRMED');

    // A replay returns exactly what the first answer was, whichever it was.
    const replay = await post(worker, '/api/v1/checkout', key).send({ reservationId });
    expect(replay.status).toBe(res.status);
    expect(replay.body).toEqual(res.body);

    const { rows } = await db.client.query(
      `SELECT from_state, to_state, replica FROM saga_steps WHERE order_id = $1 AND from_state IS DISTINCT FROM to_state ORDER BY id`,
      [orderId],
    );
    expect(rows.map((r) => `${r.from_state}>${r.to_state}@${r.replica}`)).toEqual([
      'STARTED>PAYMENT_PENDING@SLOW',
      'PAYMENT_PENDING>PAID@W',
      'PAID>ALLOCATED@W',
      'ALLOCATED>CONFIRMED@W',
    ]);
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ sold: 2, reserved: 0 });
    const charges = await pay.charges();
    expect(charges.map((c) => [c.status, c.chargeCalls])).toEqual([['CHARGED', 1]]);
    expect(await stockInvariantProblems(db.client)).toEqual([]);
    expect(await orderInvariantProblems(db.client, charges)).toEqual([]);
    expect(await i8Problems(db.client, charges)).toEqual([]);
  }, 30000);
});
