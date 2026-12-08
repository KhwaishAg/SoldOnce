import { INestApplication } from '@nestjs/common';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, http, reserve } from '../helpers/app';
import { seedStock } from '../helpers/stock';

describe('GET /metrics (real PostgreSQL)', () => {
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

  it('counts reservations by result and reads reserved units from the database', async () => {
    await seedStock(db.client, {
      nodes: [{ id: 'W1', km: 1 }],
      rows: [{ sku: 'A', node: 'W1', initial: 2 }],
    });
    await reserve(app, [{ sku: 'A', quantity: 2 }]).expect(201);
    await reserve(app, [{ sku: 'A', quantity: 1 }]).expect(409);
    const res = await http(app).get('/metrics').expect(200);
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    expect(res.text).toMatch(/soldonce_reservations_total\{result="created"\} \d+/);
    expect(res.text).toMatch(/soldonce_reservations_total\{result="out_of_stock"\} \d+/);
    expect(res.text).toContain('soldonce_reserved_units 2');
    expect(res.text).toMatch(/soldonce_http_requests_in_flight_peak [1-9]/);
    expect(res.text).toContain('soldonce_replica_info{replica="R1"} 1');
  });
});
