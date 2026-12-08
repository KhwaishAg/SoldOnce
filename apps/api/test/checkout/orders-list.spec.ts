import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, customer, http, post } from '../helpers/app';
import { startMockPayment, MockPayment } from '../helpers/payment';
import { seedStock } from '../helpers/stock';

describe('GET /orders, the paged list for the dashboard (real PostgreSQL)', () => {
  let db: TestDb;
  let pay: MockPayment;
  let app: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    pay = await startMockPayment();
    app = await createApp(db.url, { paymentUrl: pay.url });
    await seedStock(db.client, {
      nodes: [{ id: 'W1', km: 5 }],
      rows: [{ sku: 'A', node: 'W1', initial: 20 }],
    });
    const cart = { customerId: 'C', location: customer, items: [{ sku: 'A', quantity: 1 }] };
    await pay.setMode('success');
    for (let i = 0; i < 5; i++) await post(app, '/api/v1/checkout').send(cart).expect(201);
    await pay.setMode('decline');
    for (let i = 0; i < 2; i++) await post(app, '/api/v1/checkout').send(cart).expect(402);
  }, 120000);
  afterAll(async () => {
    await app?.close();
    await pay?.stop();
    await db?.stop();
  });

  it('lists newest first with saga details and counts per state', async () => {
    const res = await http(app).get('/api/v1/orders').expect(200);
    expect(res.body.items).toHaveLength(7);
    expect(res.body.counts).toEqual({ CONFIRMED: 5, PAYMENT_DECLINED: 2 });
    expect(res.body.items[0].status).toBe('PAYMENT_DECLINED'); // made last
    expect(res.body.items[0].saga).toMatchObject({ state: 'PAYMENT_DECLINED', attempts: 0 });
    const times = res.body.items.map((i: { createdAt: string }) => Date.parse(i.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(res.body.nextCursor).toBeNull();
  });

  it('filters by state', async () => {
    const res = await http(app).get('/api/v1/orders?status=CONFIRMED').expect(200);
    expect(res.body.items).toHaveLength(5);
    expect(res.body.items.every((i: { status: string }) => i.status === 'CONFIRMED')).toBe(true);
  });

  it('pages with a cursor and never repeats or skips an order', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const q: string = cursor ? `&cursor=${cursor}` : '';
      const res = await http(app).get(`/api/v1/orders?limit=3${q}`).expect(200);
      seen.push(...res.body.items.map((i: { orderId: string }) => i.orderId));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });

  it('rejects a bad state, limit or cursor', async () => {
    await http(app).get('/api/v1/orders?status=NOPE').expect(400);
    await http(app).get('/api/v1/orders?limit=0').expect(400);
    await http(app).get('/api/v1/orders?cursor=garbage').expect(400);
  });
});
