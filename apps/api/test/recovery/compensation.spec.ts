import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, http, post, reserve } from '../helpers/app';
import { startMockPayment, MockPayment } from '../helpers/payment';
import { i8Problems, orderInvariantProblems } from '../helpers/orders';
import { waitForSaga } from '../helpers/saga';
import { seedStock, stockInvariantProblems, stockOf } from '../helpers/stock';

describe('compensation after a real charge (real PostgreSQL, real mock provider)', () => {
  let db: TestDb;
  let pay: MockPayment;
  let front: INestApplication;
  let worker: INestApplication | undefined;

  beforeAll(async () => {
    db = await startMigratedDb();
    pay = await startMockPayment();
    front = await createApp(db.url, {
      paymentUrl: pay.url,
      paymentTimeoutMs: 500,
      replicaId: 'R1',
    });
  });
  afterAll(async () => {
    await Promise.all([front?.close(), worker?.close()]);
    await pay?.stop();
    await db?.stop();
  });

  it('refunds first, then releases the stock, once', async () => {
    await seedStock(db.client, {
      nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
      rows: [{ sku: 'A', node: 'W1', initial: 20 }],
    });
    await pay.setMode('timeout_after_charge'); // the card is charged, the answer is lost
    const reservationId = (await reserve(front, [{ sku: 'A', quantity: 3 }]).expect(201)).body
      .reservationId;
    const orderId = (await post(front, '/api/v1/checkout').send({ reservationId }).expect(202)).body
      .orderId;

    // No worker runs yet. Put the saga where a permanent failure after the charge leaves it:
    // compensating, with the payment charged. This is what PAID -> COMPENSATING produces.
    await db.client.query(
      `UPDATE sagas SET state = 'COMPENSATING', version = version + 1 WHERE order_id = $1`,
      [orderId],
    );
    await db.client.query(`UPDATE payments SET status = 'CHARGED' WHERE order_id = $1`, [orderId]);
    await db.client.query(`UPDATE orders SET status = 'COMPENSATING' WHERE id = $1`, [orderId]);
    await pay.setMode('success');

    worker = await createApp(db.url, { paymentUrl: pay.url, replicaId: 'W', recovery: true });
    expect(await waitForSaga(db.client, orderId, ['FAILED'])).toBe('FAILED');

    const charges = await pay.charges();
    expect(charges.map((c) => c.status)).toEqual(['REFUNDED']);
    expect((await http(front).get(`/api/v1/orders/${orderId}`)).body).toMatchObject({
      status: 'FAILED',
      payment: { status: 'REFUNDED' },
    });
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ reserved: 0, sold: 0, onHand: 20 });
    expect(await stockInvariantProblems(db.client)).toEqual([]);
    expect(await orderInvariantProblems(db.client, charges)).toEqual([]);
    expect(await i8Problems(db.client, charges)).toEqual([]);
  }, 30000);
});
