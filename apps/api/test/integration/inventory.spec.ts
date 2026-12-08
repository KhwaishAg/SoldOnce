import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, http, post, reserve } from '../helpers/app';
import { seedStock, stockInvariantProblems, stockOf } from '../helpers/stock';

describe('inventory endpoints (real PostgreSQL)', () => {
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
        { sku: 'B', node: 'W1', initial: 4 },
      ],
    });
  });

  afterEach(async () => {
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  });

  it('lists stock with free and sellable, and filters by sku and node', async () => {
    const all = await http(app).get('/api/v1/inventory').expect(200);
    expect(all.body.items).toHaveLength(3);
    const s7 = (await http(app).get('/api/v1/inventory?sku=A&nodeId=S7').expect(200)).body.items;
    expect(s7).toEqual([
      {
        sku: 'A',
        nodeId: 'S7',
        initialQty: 3,
        onHand: 3,
        reserved: 0,
        sold: 0,
        safetyStock: 2,
        free: 3,
        sellable: 1,
      },
    ]);
    const onlyB = (await http(app).get('/api/v1/inventory?sku=B').expect(200)).body.items;
    expect(onlyB.map((r: { sku: string }) => r.sku)).toEqual(['B']);
  });

  it('pages with limit and offset, and rejects a bad limit', async () => {
    const page = await http(app).get('/api/v1/inventory?limit=2&offset=1').expect(200);
    expect(page.body.items).toHaveLength(2);
    await http(app).get('/api/v1/inventory?limit=0').expect(400);
    await http(app).get('/api/v1/inventory?limit=abc').expect(400);
  });

  describe('POST /inventory/adjustments', () => {
    const adjust = (body: object) => post(app, '/api/v1/inventory/adjustments').send(body);

    it('adds stock: initial and on_hand move together, sold and reserved do not', async () => {
      const res = await adjust({ sku: 'B', nodeId: 'W1', delta: 5 }).expect(201);
      expect(res.body).toMatchObject({
        sku: 'B',
        nodeId: 'W1',
        delta: 5,
        initialQty: 9,
        onHand: 9,
      });
      expect(await stockOf(db.client, 'B', 'W1')).toEqual({
        initial: 9,
        onHand: 9,
        reserved: 0,
        sold: 0,
        safety: 0,
      });
      const { rows } = await db.client.query(
        `SELECT type, qty FROM stock_ledger WHERE type = 'ADJUST'`,
      );
      expect(rows).toEqual([{ type: 'ADJUST', qty: 5 }]);
    });

    it('removes stock down to reserved + safety stock, and no further', async () => {
      await reserve(app, [{ sku: 'B', quantity: 3 }]).expect(201);
      await adjust({ sku: 'B', nodeId: 'W1', delta: -1 }).expect(201); // on_hand 3 = reserved 3
      const res = await adjust({ sku: 'B', nodeId: 'W1', delta: -1 }).expect(409);
      expect(res.body.error.code).toBe('ADJUSTMENT_REJECTED');
      expect((await stockOf(db.client, 'B', 'W1')).onHand).toBe(3);
    });

    it('cannot remove safety stock', async () => {
      await adjust({ sku: 'A', nodeId: 'S7', delta: -1 }).expect(201); // on_hand 2 = safety 2
      await adjust({ sku: 'A', nodeId: 'S7', delta: -1 }).expect(409);
    });

    it('returns 404 for stock that does not exist', async () => {
      const res = await adjust({ sku: 'A', nodeId: 'NOPE', delta: 1 }).expect(404);
      expect(res.body.error.code).toBe('INVENTORY_NOT_FOUND');
    });

    it.each([
      ['zero delta', { sku: 'A', nodeId: 'W1', delta: 0 }],
      ['fractional delta', { sku: 'A', nodeId: 'W1', delta: 1.5 }],
      ['missing sku', { nodeId: 'W1', delta: 1 }],
      ['huge delta', { sku: 'A', nodeId: 'W1', delta: 10000000 }],
    ])('rejects invalid input: %s', async (_n, body) => {
      const res = await adjust(body).expect(400);
      expect(res.body.error.code).toBe('INVALID_REQUEST');
    });
  });
});
