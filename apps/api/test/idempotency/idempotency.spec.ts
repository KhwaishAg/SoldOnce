import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, customer, http } from '../helpers/app';
import { seedStock, stockInvariantProblems, stockOf, totalReserved } from '../helpers/stock';
import { requestHash } from '../../src/idempotency/canonical';

const cart = (sku: string, quantity: number) => ({
  customerId: 'C-1',
  location: customer,
  items: [{ sku, quantity }],
});

/** POST /reservations with an explicit key (null = send no key). */
function create(app: INestApplication, key: string | null, body: object, clientId?: string) {
  let req = http(app).post('/api/v1/reservations');
  if (key !== null) req = req.set('Idempotency-Key', key);
  if (clientId) req = req.set('X-Client-Id', clientId);
  return req.send(body);
}

describe('idempotency (real PostgreSQL, two app instances)', () => {
  let db: TestDb;
  let r1: INestApplication;
  let r2: INestApplication;
  /** Short timeouts, for the tests that wait on purpose. */
  let fast: INestApplication;

  beforeAll(async () => {
    db = await startMigratedDb();
    r1 = await createApp(db.url, { replicaId: 'R1' });
    r2 = await createApp(db.url, { replicaId: 'R2' });
    fast = await createApp(db.url, {
      replicaId: 'R3',
      idempotencyWaitMs: 1500,
      idempotencyLockTimeoutMs: 1000,
    });
  });
  afterAll(async () => {
    await Promise.all([r1?.close(), r2?.close(), fast?.close()]);
    await db?.stop();
  });

  beforeEach(async () => {
    await seedStock(db.client, {
      nodes: [{ id: 'W1', type: 'WAREHOUSE', km: 10 }],
      rows: [
        { sku: 'A', node: 'W1', initial: 10 },
        { sku: 'B', node: 'W1', initial: 10 },
      ],
    });
  });

  afterEach(async () => {
    expect(await stockInvariantProblems(db.client)).toEqual([]);
  });

  const count = async (table: string) =>
    Number((await db.client.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

  describe('the key is required', () => {
    it('refuses a POST without Idempotency-Key on every write route', async () => {
      const id = '00000000-0000-0000-0000-000000000001';
      const responses = await Promise.all([
        create(r1, null, cart('A', 1)),
        http(r1).post(`/api/v1/reservations/${id}/release`),
        http(r1).post('/api/v1/inventory/adjustments').send({ sku: 'A', nodeId: 'W1', delta: 1 }),
      ]);
      for (const res of responses) {
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      }
      expect(await count('reservations')).toBe(0);
    });

    it('refuses an empty key and an over-long X-Client-Id', async () => {
      expect((await create(r1, '  ', cart('A', 1))).body.error.code).toBe(
        'IDEMPOTENCY_KEY_REQUIRED',
      );
      const res = await create(r1, randomUUID(), cart('A', 1), 'x'.repeat(65));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_REQUEST');
    });

    it('does not use up the key when the body is invalid', async () => {
      const key = randomUUID();
      await create(r1, key, { customerId: 'C' }).expect(400);
      await create(r1, key, cart('A', 1)).expect(201);
      expect(await count('reservations')).toBe(1);
    });
  });

  describe('replay', () => {
    it('returns the original status and body, and holds the stock once', async () => {
      const key = randomUUID();
      const first = await create(r1, key, cart('A', 3)).expect(201);
      const again = await create(r2, key, cart('A', 3)).expect(201);
      expect(again.body).toEqual(first.body);
      expect(again.headers['idempotency-replayed']).toBe('true');
      expect(first.headers['idempotency-replayed']).toBeUndefined();
      expect(await count('reservations')).toBe(1);
      expect(await totalReserved(db.client)).toBe(3);
    });

    it('treats the same request with its JSON keys in another order as a replay', async () => {
      const key = randomUUID();
      const first = await create(r1, key, {
        customerId: 'C-1',
        location: customer,
        items: [{ sku: 'A', quantity: 1 }],
      });
      const reordered = await http(r1)
        .post('/api/v1/reservations')
        .set('Idempotency-Key', key)
        .set('Content-Type', 'application/json')
        .send(
          '{"items":[{"quantity":1,"sku":"A"}],"location":{"lng":0,"lat":0},"customerId":"C-1"}',
        );
      expect(reordered.status).toBe(201);
      expect(reordered.body).toEqual(first.body);
      expect(await count('reservations')).toBe(1);
    });

    it('stores a final 409 OUT_OF_STOCK under the key and replays it unchanged', async () => {
      const key = randomUUID();
      const first = await create(r1, key, cart('A', 11)).expect(409);
      await http(r1)
        .post('/api/v1/inventory/adjustments')
        .set('Idempotency-Key', randomUUID())
        .send({ sku: 'A', nodeId: 'W1', delta: 5 })
        .expect(201);
      const replay = await create(r2, key, cart('A', 11)).expect(409);
      expect(replay.body).toEqual(first.body);
      expect(await count('reservations')).toBe(0);
      await create(r1, randomUUID(), cart('A', 11)).expect(201); // a new key sees the new stock
    });

    it('releases once even when the release is sent twice with one key', async () => {
      const created = await create(r1, randomUUID(), cart('A', 4)).expect(201);
      const key = randomUUID();
      const path = `/api/v1/reservations/${created.body.reservationId}/release`;
      const a = await http(r1).post(path).set('Idempotency-Key', key).expect(200);
      const b = await http(r2).post(path).set('Idempotency-Key', key).expect(200);
      expect(b.body).toEqual(a.body);
      expect(await totalReserved(db.client)).toBe(0);
      const { rows } = await db.client.query(
        `SELECT count(*)::int AS n FROM stock_ledger WHERE type = 'RELEASE'`,
      );
      expect(rows[0].n).toBe(1);
    });

    it('applies an adjustment once when it is sent twice with one key', async () => {
      const key = randomUUID();
      const send = (app: INestApplication) =>
        http(app)
          .post('/api/v1/inventory/adjustments')
          .set('Idempotency-Key', key)
          .send({ sku: 'B', nodeId: 'W1', delta: 5 });
      const a = await send(r1).expect(201);
      const b = await send(r2).expect(201);
      expect(b.body).toEqual(a.body);
      expect((await stockOf(db.client, 'B', 'W1')).onHand).toBe(15);
    });
  });

  describe('a different request under the same key', () => {
    it('is refused with 422 IDEMPOTENCY_KEY_REUSED and changes nothing', async () => {
      const key = randomUUID();
      await create(r1, key, cart('A', 3)).expect(201);
      const res = await create(r2, key, cart('A', 5)).expect(422);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await totalReserved(db.client)).toBe(3);
    });

    it('is scoped by client and route: the same key elsewhere is a new request', async () => {
      const key = randomUUID();
      await create(r1, key, cart('A', 1)).expect(201);
      await create(r1, key, cart('A', 1), 'client-b').expect(201);
      await http(r1)
        .post('/api/v1/inventory/adjustments')
        .set('Idempotency-Key', key)
        .send({ sku: 'A', nodeId: 'W1', delta: 1 })
        .expect(201);
      expect(await count('reservations')).toBe(2);
    });
  });

  describe('concurrency', () => {
    it('100 concurrent requests with one key make exactly one reservation', async () => {
      const key = randomUUID();
      const apps = [r1, r2];
      const results = await Promise.all(
        Array.from({ length: 100 }, (_, i) => create(apps[i % 2], key, cart('A', 2))),
      );
      expect(results.map((r) => r.status)).toEqual(Array(100).fill(201));
      expect(new Set(results.map((r) => r.body.reservationId)).size).toBe(1);
      expect(results.filter((r) => r.headers['idempotency-replayed'] === 'true')).toHaveLength(99);
      expect(await count('reservations')).toBe(1);
      expect(await totalReserved(db.client)).toBe(2);
      const { rows } = await db.client.query(
        `SELECT count(*)::int AS n FROM stock_ledger WHERE type = 'HOLD'`,
      );
      expect(rows[0].n).toBe(1);
    }, 60000);
  });

  describe('an error just before commit', () => {
    afterEach(async () => {
      await db.client.query('DROP TRIGGER IF EXISTS fail_complete ON idempotency_records');
    });

    it('rolls back the effect and the key together, so a retry runs fresh (a forced error; the real kill -9 test is in Phase 5)', async () => {
      await db.client.query(`
        CREATE OR REPLACE FUNCTION fail_complete() RETURNS trigger AS $$
        BEGIN
          IF NEW.response_code = 201 THEN RAISE EXCEPTION 'forced error just before commit'; END IF;
          RETURN NEW;
        END $$ LANGUAGE plpgsql`);
      await db.client.query(
        `CREATE TRIGGER fail_complete BEFORE UPDATE ON idempotency_records FOR EACH ROW EXECUTE FUNCTION fail_complete()`,
      );
      const key = randomUUID();
      const crashed = await create(r1, key, cart('A', 3));
      expect(crashed.status).toBe(500);
      expect(await count('reservations')).toBe(0);
      expect(await count('idempotency_records')).toBe(0);
      expect(await totalReserved(db.client)).toBe(0);

      await db.client.query('DROP TRIGGER fail_complete ON idempotency_records');
      const retry = await create(r2, key, cart('A', 3)).expect(201);
      expect(retry.headers['idempotency-replayed']).toBeUndefined();
      expect(await count('reservations')).toBe(1);
    });
  });

  describe('waiting duplicates', () => {
    it('hundreds of duplicates of a slow request do not exhaust the pool: other requests still succeed', async () => {
      const blocker = new Client({ connectionString: db.url });
      await blocker.connect();
      await blocker.query('BEGIN');
      await blocker.query(`SELECT 1 FROM inventory WHERE sku = 'A' FOR UPDATE`); // stalls any hold on A

      const key = randomUUID();
      const apps = [r1, r2];
      const first = create(r1, key, cart('A', 1)).then((r) => r);
      await new Promise((r) => setTimeout(r, 300));
      const duplicates = Array.from({ length: 300 }, (_, i) =>
        create(apps[i % 2], key, cart('A', 1)).then((r) => r),
      );
      await new Promise((r) => setTimeout(r, 500));

      const started = Date.now();
      const other = await create(r1, randomUUID(), cart('B', 1));
      const tookMs = Date.now() - started;
      expect(other.status).toBe(201);
      expect(tookMs).toBeLessThan(3000);

      await blocker.query('COMMIT');
      await blocker.end();
      const all = await Promise.all([first, ...duplicates]);
      expect(all.every((r) => r.status === 201)).toBe(true);
      expect(new Set(all.map((r) => r.body.reservationId)).size).toBe(1);
      expect(await totalReserved(db.client, 'A')).toBe(1);
    }, 60000);

    it('a duplicate that blocks on an uncommitted key gets 409 REQUEST_IN_PROGRESS at lock_timeout, then succeeds later', async () => {
      const body = cart('A', 1);
      const key = randomUUID();
      const other = new Client({ connectionString: db.url });
      await other.connect();
      await other.query('BEGIN');
      await other.query(
        `INSERT INTO idempotency_records (client_id, route, key, request_hash, status)
         VALUES ('anonymous', 'POST /api/v1/reservations', $1, $2, 'IN_PROGRESS')`,
        [key, requestHash(body)],
      );
      const res = await create(fast, key, body);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('REQUEST_IN_PROGRESS');
      expect(res.headers['retry-after']).toBeDefined();

      await other.query('ROLLBACK');
      await other.end();
      await create(fast, key, body).expect(201);
    }, 20000);
  });

  describe('a key that is IN_PROGRESS (a checkout)', () => {
    const insertInProgress = (key: string, body: object) =>
      db.client.query(
        `INSERT INTO idempotency_records (client_id, route, key, request_hash, status)
         VALUES ('anonymous', 'POST /api/v1/reservations', $1, $2, 'IN_PROGRESS')`,
        [key, requestHash(body)],
      );

    it('polls and returns the stored result once the first request finishes', async () => {
      const body = cart('A', 1);
      const key = randomUUID();
      await insertInProgress(key, body);
      setTimeout(() => {
        void db.client.query(
          `UPDATE idempotency_records SET status = 'COMPLETED', response_code = 201,
             response_body = '{"reservationId":"done"}'::jsonb WHERE key = $1`,
          [key],
        );
      }, 600);
      const res = await create(fast, key, body);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ reservationId: 'done' });
      expect(res.headers['idempotency-replayed']).toBe('true');
    });

    it('gives up with 409 REQUEST_IN_PROGRESS and Retry-After when it never finishes', async () => {
      const body = cart('A', 1);
      const key = randomUUID();
      await insertInProgress(key, body);
      const started = Date.now();
      const res = await create(fast, key, body);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('REQUEST_IN_PROGRESS');
      expect(res.headers['retry-after']).toBeDefined();
      expect(Date.now() - started).toBeLessThan(4000);
    });

    it('answers 422 at once if the waiting request is different', async () => {
      const key = randomUUID();
      await insertInProgress(key, cart('A', 1));
      const res = await create(fast, key, cart('A', 2));
      expect(res.status).toBe(422);
    });
  });
});
