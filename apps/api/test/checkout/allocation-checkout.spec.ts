import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, customer, http, post } from '../helpers/app';
import { startMockPayment, MockPayment } from '../helpers/payment';
import { orderInvariantProblems } from '../helpers/orders';
import { seedStock, stockInvariantProblems, stockOf } from '../helpers/stock';
import { AllocationStore } from '../../src/allocation/allocation.store';

describe('allocation at checkout (real PostgreSQL)', () => {
  let db: TestDb;
  let pay: MockPayment;
  let app: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    pay = await startMockPayment();
    app = await createApp(db.url, { paymentUrl: pay.url });
  });
  afterAll(async () => {
    await app?.close();
    await pay?.stop();
    await db?.stop();
  });

  beforeEach(async () => {
    await pay.reset();
    await pay.setMode('success');
  });
  afterEach(async () => {
    expect(await stockInvariantProblems(db.client)).toEqual([]);
    expect(await orderInvariantProblems(db.client, await pay.charges())).toEqual([]);
  });

  const fewestShipments = (cSafety = 0) =>
    seedStock(db.client, {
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
        { sku: 'C', node: 'W2', initial: 5 + cSafety, safety: cSafety },
      ],
    });
  const cart = {
    customerId: 'C-1',
    location: customer,
    items: ['A', 'B', 'C'].map((sku) => ({ sku, quantity: 1 })),
  };

  it('fewest shipments: the reservation holds W1 + S7, checkout moves everything to W2', async () => {
    await fewestShipments();
    const reservation = await post(app, '/api/v1/reservations').send(cart).expect(201);
    const holds = (await http(app).get(`/api/v1/reservations/${reservation.body.reservationId}`))
      .body.holds;
    expect(new Set(holds.map((h: { nodeId: string }) => h.nodeId))).toEqual(new Set(['W1', 'S7']));

    const res = await post(app, '/api/v1/checkout')
      .send({ reservationId: reservation.body.reservationId })
      .expect(201);
    const order = (await http(app).get(`/api/v1/orders/${res.body.orderId}`)).body;
    expect(new Set(order.allocations.map((a: { nodeId: string }) => a.nodeId))).toEqual(
      new Set(['W2']),
    );
    expect(await stockOf(db.client, 'A', 'W2')).toMatchObject({ sold: 1, reserved: 0 });
    expect(await stockOf(db.client, 'A', 'W1')).toMatchObject({ sold: 0, reserved: 0, onHand: 5 });
    expect(await stockOf(db.client, 'C', 'S7')).toMatchObject({ sold: 0, reserved: 0, onHand: 5 });

    const { rows } = await db.client.query(
      `SELECT count(*)::int AS n FROM stock_ledger WHERE type = 'MOVE'`,
    );
    expect(rows[0].n).toBe(6); // 3 lines: -1 at the old node, +1 at W2

    const why = (await http(app).get(`/api/v1/orders/${res.body.orderId}/allocation`).expect(200))
      .body;
    expect(why).toMatchObject({
      algorithm: 'bnb-v1',
      optimal: true,
      shipments: 1,
      selected: [{ node: 'W2', reason: 'covers all 3 lines in one shipment' }],
    });
    expect(why.totalDistanceKm).toBeCloseTo(40, 0);
    expect(why.rejected).toContainEqual({
      nodes: ['S7', 'W1'],
      reason: '2 shipments (nearest node per line)',
    });
    expect(why.nodesExplored).toBeGreaterThan(0);
  });

  it('respects safety stock: W2 cannot give C, so the order keeps two shipments', async () => {
    await fewestShipments(2); // W2 has 5 sellable C... plus 2 safety; take the sellable away
    await db.client.query(
      `UPDATE inventory SET initial_qty = initial_qty - 5, on_hand = on_hand - 5 WHERE sku = 'C' AND node_id = 'W2'`,
    );
    await db.client.query(
      `INSERT INTO stock_ledger (sku, node_id, type, qty, reference_id) VALUES ('C', 'W2', 'ADJUST', -5, 'test')`,
    );
    const reservation = await post(app, '/api/v1/reservations').send(cart).expect(201);
    const res = await post(app, '/api/v1/checkout')
      .send({ reservationId: reservation.body.reservationId })
      .expect(201);
    const why = (await http(app).get(`/api/v1/orders/${res.body.orderId}/allocation`)).body;
    expect(why.shipments).toBe(2);
    expect((await stockOf(db.client, 'C', 'W2')).sold).toBe(0);
  });

  it('a hold move that cannot get its stock fails safely: nothing changes', async () => {
    await fewestShipments();
    const reservation = await post(app, '/api/v1/reservations').send(cart).expect(201);
    const reservationId = reservation.body.reservationId;
    // Someone else takes W2's A after the plan was made.
    await post(app, '/api/v1/reservations')
      .send({
        customerId: 'C-2',
        location: { lat: 0, lng: 0.36 },
        items: [{ sku: 'A', quantity: 5 }],
      })
      .expect(201);
    const store = app.get(AllocationStore);
    const before = await db.client.query(
      `SELECT sku, node_id, qty FROM reservation_lines WHERE reservation_id = $1 ORDER BY 1, 2`,
      [reservationId],
    );
    const moved = await store.tryMoveHolds(reservationId, [
      { sku: 'A', nodeId: 'W2', qty: 1, distanceKm: 40 },
      { sku: 'B', nodeId: 'W2', qty: 1, distanceKm: 40 },
      { sku: 'C', nodeId: 'W2', qty: 1, distanceKm: 40 },
    ]);
    expect(moved).toBe(false);
    const after = await db.client.query(
      `SELECT sku, node_id, qty FROM reservation_lines WHERE reservation_id = $1 ORDER BY 1, 2`,
      [reservationId],
    );
    expect(after.rows).toEqual(before.rows);
    expect(await stockOf(db.client, 'B', 'W2')).toMatchObject({ reserved: 0 });
  });
});
