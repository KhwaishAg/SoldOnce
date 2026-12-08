import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { startMigratedDb, TestDb } from '../helpers/db';
import { appEnv, createApp, post, reserve } from '../helpers/app';
import { startMockPayment, MockPayment } from '../helpers/payment';
import { i8Problems, orderInvariantProblems } from '../helpers/orders';
import { startApiProcess } from '../helpers/process';
import { onlyOrderId, waitForSaga } from '../helpers/saga';
import { seedStock, stockInvariantProblems, stockOf } from '../helpers/stock';
import { SagaWorker } from '../../src/workers/saga-worker';

/**
 * FR-11 and FR-9. For each named crash point, a real API process (R1) is SIGKILLed at that step,
 * like `kill -9`. Another instance (R2) must find the persisted saga and settle it, within 30 s,
 * with every invariant holding and the stock never left reserved.
 */
describe('crash recovery at every crash point (real SIGKILL)', () => {
  let db: TestDb;
  let pay: MockPayment;
  let r2: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    pay = await startMockPayment();
    // R2's worker is ticked by hand, and only after R1 has died, so it cannot take R1's work early.
    r2 = await createApp(db.url, { paymentUrl: pay.url, replicaId: 'R2', leaseSeconds: 5 });
  });
  let ticking: NodeJS.Timeout | undefined;
  afterEach(() => clearInterval(ticking));
  afterAll(async () => {
    await r2?.close();
    await pay?.stop();
    await db?.stop();
  });

  beforeEach(async () => {
    await pay.reset();
    await seedStock(db.client, {
      nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
      rows: [{ sku: 'A', node: 'W1', initial: 10 }],
    });
  });

  async function crashAt(point: string, opts: { mode: string; recovery: boolean }) {
    await pay.setMode(opts.mode);
    const env = appEnv(db.url, {
      paymentUrl: pay.url,
      replicaId: 'R1',
      leaseSeconds: 2,
      recovery: opts.recovery,
    });
    const r1 = await startApiProcess({ ...env, CRASH_AT: point });
    const reservationId = (await reserve(r2, [{ sku: 'A', quantity: 3 }]).expect(201)).body
      .reservationId;
    const key = randomUUID();
    const sent = fetch(`${r1.url}/api/v1/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ reservationId }),
    }).then(
      (r) => r.status,
      () => 'connection lost',
    );
    const exit = await Promise.race([
      r1.exited,
      new Promise<null>((r) => setTimeout(() => r(null), 20000)),
    ]);
    if (exit === null) r1.kill();
    expect(exit).not.toBeNull(); // the crash point really killed the process
    await sent;
    const worker = r2.get(SagaWorker);
    ticking = setInterval(() => void worker.tick(), 200); // now R2 recovers
    return { key, reservationId, crashedAt: Date.now() };
  }

  async function checkSettled(
    orderId: string,
    expected: 'CONFIRMED' | 'FAILED',
    crashedAt: number,
  ) {
    expect(await waitForSaga(db.client, orderId, ['CONFIRMED', 'FAILED'], 30000)).toBe(expected);
    expect(Date.now() - crashedAt).toBeLessThan(30000); // FR-9: reclaimed within 30 s
    const charges = await pay.charges();
    expect(await stockInvariantProblems(db.client)).toEqual([]);
    expect(await orderInvariantProblems(db.client, charges)).toEqual([]);
    expect(await i8Problems(db.client, charges)).toEqual([]);
    expect((await stockOf(db.client, 'A', 'W1')).reserved).toBe(0); // nothing reserved forever
    return charges;
  }

  it.each([
    'AFTER_SAGA_CREATED',
    'AFTER_PAYMENT_CALL',
    'AFTER_PAID',
    'AFTER_HOLDS_MOVED',
    'BEFORE_CONFIRM_COMMIT',
  ])(
    'killed at %s: the other replica finishes the order, charged exactly once',
    async (point) => {
      const { key, reservationId, crashedAt } = await crashAt(point, {
        mode: 'success',
        recovery: false,
      });
      const orderId = await onlyOrderId(db.client);
      const charges = await checkSettled(orderId, 'CONFIRMED', crashedAt);
      expect(charges.map((c) => [c.status, c.chargeCalls])).toEqual([['CHARGED', 1]]);
      expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ sold: 3, onHand: 7 });
      // The client retries with its key and gets the final answer the recovery worker stored.
      const replay = await post(r2, '/api/v1/checkout', key).send({ reservationId });
      expect(replay.status).toBe(201);
      expect(replay.body).toMatchObject({ orderId, status: 'CONFIRMED' });
    },
    60000,
  );

  it('killed DURING_COMPENSATION: the other replica resumes and releases the stock once', async () => {
    // The charge never happens, so R1's own worker voids it, starts compensating, and dies there.
    const { crashedAt } = await crashAt('DURING_COMPENSATION', {
      mode: 'timeout_before_charge',
      recovery: true,
    });
    const orderId = await onlyOrderId(db.client);
    const charges = await checkSettled(orderId, 'FAILED', crashedAt);
    expect(charges.map((c) => c.status)).toEqual(['VOIDED']);
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ sold: 0, onHand: 10 });
    const { rows } = await db.client.query(
      `SELECT count(*)::int AS n FROM stock_ledger WHERE type = 'RELEASE'`,
    );
    expect(rows[0].n).toBe(1);
  }, 60000);
});
