import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, customer, http, post, reserve } from '../helpers/app';
import { startMockPayment, MockPayment } from '../helpers/payment';
import { seedStock } from '../helpers/stock';

describe('history endpoints for the dashboard (real PostgreSQL)', () => {
  let db: TestDb;
  let pay: MockPayment;
  let app: INestApplication;
  let orderId: string;

  beforeAll(async () => {
    db = await startMigratedDb();
    pay = await startMockPayment();
    app = await createApp(db.url, { paymentUrl: pay.url });
    await seedStock(db.client, {
      nodes: [
        { id: 'W1', type: 'WAREHOUSE', km: 10 },
        { id: 'S7', km: 5 },
        { id: 'W2', type: 'WAREHOUSE', km: 40 },
      ],
      rows: [
        { sku: 'A', node: 'W1', initial: 5 },
        { sku: 'B', node: 'W1', initial: 5 },
        { sku: 'C', node: 'S7', initial: 5 },
        { sku: 'A', node: 'W2', initial: 5 },
        { sku: 'B', node: 'W2', initial: 5 },
        { sku: 'C', node: 'W2', initial: 5 },
      ],
    });
    await pay.setMode('success');
    const items = ['A', 'B', 'C'].map((sku) => ({ sku, quantity: 1 }));
    orderId = (
      await post(app, '/api/v1/checkout')
        .send({ customerId: 'C-1', location: customer, items })
        .expect(201)
    ).body.orderId;
    await reserve(app, [{ sku: 'A', quantity: 2 }]).expect(201);
  }, 120000);
  afterAll(async () => {
    await app?.close();
    await pay?.stop();
    await db?.stop();
  });

  it('lists reservations newest first with units, counts and the database time', async () => {
    const res = (await http(app).get('/api/v1/reservations').expect(200)).body;
    expect(res.items).toHaveLength(2);
    expect(res.items[0]).toMatchObject({ status: 'HELD', units: 2, lines: 1 });
    expect(res.counts).toEqual({ HELD: 1, CONSUMED: 1 });
    expect(Date.parse(res.now)).not.toBeNaN();
    const held = (await http(app).get('/api/v1/reservations?status=HELD').expect(200)).body;
    expect(held.items).toHaveLength(1);
    await http(app).get('/api/v1/reservations?status=NOPE').expect(400);
  });

  it('shows the ledger of one SKU at one node, newest first', async () => {
    const res = (await http(app).get('/api/v1/inventory/A/W2/ledger').expect(200)).body;
    expect(res.items.map((i: { type: string }) => i.type)).toEqual(['SALE', 'MOVE', 'SEED']);
    await http(app).get('/api/v1/inventory/A/NOPE/ledger').expect(404);
  });

  it('merges recent saga steps and stock movements by time', async () => {
    const res = (await http(app).get('/api/v1/activity?limit=50').expect(200)).body;
    const kinds = new Set(res.items.map((i: { kind: string }) => i.kind));
    expect(kinds).toEqual(new Set(['saga', 'stock']));
    const times = res.items.map((i: { at: string }) => Date.parse(i.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it('gives the allocation explanation the positions needed to draw it', async () => {
    const res = (await http(app).get(`/api/v1/orders/${orderId}/allocation`).expect(200)).body;
    expect(res.customer).toEqual({ lat: 0, lng: 0 });
    const byId = Object.fromEntries(
      res.nodes.map((n: { id: string; distanceKm: number }) => [n.id, n.distanceKm]),
    );
    expect(byId.W2).toBeCloseTo(40, 0);
    expect(byId.W1).toBeCloseTo(10, 0);
    expect(byId.S7).toBeCloseTo(5, 0);
  });
});
