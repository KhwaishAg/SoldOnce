import { PoolClient } from 'pg';
import { startMigratedDb, TestDb } from '../helpers/db';
import { DatabaseService } from '../../src/common/database.service';

describe('DatabaseService.transaction when the connection dies (real PostgreSQL)', () => {
  let db: TestDb;
  let svc: DatabaseService;

  beforeAll(async () => {
    db = await startMigratedDb();
    process.env.DATABASE_URL = db.url;
    svc = new DatabaseService();
  });
  afterAll(async () => {
    await svc?.onApplicationShutdown();
    await db?.stop();
  });

  it('releases a client whose rollback failed with the error, so the pool never reuses it', async () => {
    const released: unknown[] = [];
    const realConnect = svc.pool.connect.bind(svc.pool) as () => Promise<PoolClient>;
    const spy = jest.spyOn(svc.pool, 'connect').mockImplementation((async () => {
      const client = await realConnect();
      const realRelease = client.release.bind(client);
      client.release = (err?: Error | boolean) => {
        released.push(err);
        return realRelease(err);
      };
      return client;
    }) as never);

    await expect(
      svc.transaction(async (client) => {
        const { rows } = await client.query('SELECT pg_backend_pid() AS pid');
        await db.client.query('SELECT pg_terminate_backend($1)', [rows[0].pid]); // the connection dies
        await client.query('SELECT 1');
      }),
    ).rejects.toThrow();
    spy.mockRestore();

    expect(released).toHaveLength(1);
    expect(released[0]).toBeInstanceOf(Error);
  });

  it('keeps working after a connection died', async () => {
    const results = await Promise.all(
      Array.from({ length: 40 }, () => svc.pool.query('SELECT 1 AS ok')),
    );
    expect(results.every((r) => r.rows[0].ok === 1)).toBe(true);
    await expect(
      svc.transaction(async (c) => (await c.query('SELECT 2 AS v')).rows[0].v),
    ).resolves.toBe(2);
  });
});
