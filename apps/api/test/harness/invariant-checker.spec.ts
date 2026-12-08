import { INestApplication } from '@nestjs/common';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, customer, post } from '../helpers/app';
import { startMockPayment, MockPayment } from '../helpers/payment';
import { seedStock } from '../helpers/stock';

const HARNESS = path.resolve(__dirname, '../../../../harness');

/** Runs the harness invariant checker as its own program, like the demo does. */
function runChecker(db: TestDb, pay: MockPayment) {
  const res = spawnSync(
    process.execPath,
    [
      path.join(HARNESS, 'node_modules/ts-node/dist/bin.js'),
      '--transpile-only',
      'invariants/src/cli.ts',
      '--wait',
      '5',
    ],
    {
      cwd: HARNESS,
      env: { ...process.env, DATABASE_URL: db.url, PAYMENT_URL: pay.url },
      encoding: 'utf8',
    },
  );
  return { code: res.status, out: res.stdout };
}

describe('harness invariant checker, run as a separate program', () => {
  let db: TestDb;
  let pay: MockPayment;
  let app: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    pay = await startMockPayment();
    app = await createApp(db.url, { paymentUrl: pay.url });
    await seedStock(db.client, {
      nodes: [{ id: 'W1', km: 5 }],
      rows: [{ sku: 'A', node: 'W1', initial: 10 }],
    });
    const cart = (q: number) => ({
      customerId: 'C',
      location: customer,
      items: [{ sku: 'A', quantity: q }],
    });
    await pay.setMode('success');
    await post(app, '/api/v1/checkout').send(cart(2)).expect(201);
    await pay.setMode('decline');
    await post(app, '/api/v1/checkout').send(cart(1)).expect(402);
    await post(app, '/api/v1/reservations').send(cart(3)).expect(201); // an open hold
  }, 120000);
  afterAll(async () => {
    await app?.close();
    await pay?.stop();
    await db?.stop();
  });

  it('passes on a real, consistent state and exits 0', () => {
    const { code, out } = runChecker(db, pay);
    expect(out).toContain('ALL PASS');
    for (const id of ['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7', 'I8', 'I9'])
      expect(out).toMatch(new RegExp(`PASS {2}${id} `));
    expect(code).toBe(0);
  }, 60000);

  it('catches a charge at the provider that has no confirmed order (I8) and exits 1', async () => {
    await fetch(`${pay.url}/admin/mode`, {
      method: 'PUT',
      body: JSON.stringify({ mode: 'success' }),
    });
    await fetch(`${pay.url}/charges`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference: 'stray-charge', amountMinor: 100 }),
    });
    const { code, out } = runChecker(db, pay);
    expect(out).toMatch(/FAIL {2}I8 /);
    expect(code).toBe(1);
    await fetch(`${pay.url}/charges/stray-charge/refund`, { method: 'POST' }); // undo for the next test
  }, 60000);

  it('catches stock that does not add up (I1, I5, I7) and exits 1', async () => {
    await db.client.query(
      `UPDATE inventory SET sold = sold + 1, on_hand = on_hand - 1 WHERE sku = 'A'`,
    );
    const { code, out } = runChecker(db, pay);
    expect(out).toMatch(/FAIL {2}I5 /);
    expect(out).toMatch(/FAIL {2}I7 /);
    expect(code).toBe(1);
    await db.client.query(
      `UPDATE inventory SET sold = sold - 1, on_hand = on_hand + 1 WHERE sku = 'A'`,
    );
  }, 60000);

  it('catches holds that do not match the reserved count (I4)', async () => {
    await db.client.query(`UPDATE inventory SET reserved = reserved + 1 WHERE sku = 'A'`);
    const { code, out } = runChecker(db, pay);
    expect(out).toMatch(/FAIL {2}I4 /);
    expect(code).toBe(1);
    await db.client.query(`UPDATE inventory SET reserved = reserved - 1 WHERE sku = 'A'`);
  }, 60000);
});
