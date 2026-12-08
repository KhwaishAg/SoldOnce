import { execSync } from 'node:child_process';
import path from 'node:path';
import { startMigratedDb, TestDb } from '../helpers/db';

// The generator lives in harness/ and is run as a separate program, never imported.
const HARNESS = path.resolve(__dirname, '../../../../harness');
function runSeed(db: TestDb, args: string): string {
  return execSync(`npx ts-node data-generator/src/cli.ts ${args}`, {
    cwd: HARNESS,
    env: { ...process.env, DATABASE_URL: db.url },
    encoding: 'utf8',
  });
}

describe('seed data generator against a migrated database', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await startMigratedDb();
  });
  afterAll(async () => db?.stop());

  const count = async (table: string) =>
    Number((await db.client.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

  it('loads 205 nodes, 50 SKUs and 1200 sellable units', async () => {
    runSeed(db, '--seed 20261208');
    expect(await count('nodes')).toBe(205);
    expect(await count('products')).toBe(50);
    const { rows } = await db.client.query(
      `SELECT sum(initial_qty - safety_stock)::int AS sellable FROM inventory`,
    );
    expect(rows[0].sellable).toBe(1200);
  });

  it('leaves every stock row satisfying I1 to I3', async () => {
    const { rows } = await db.client.query(
      `SELECT count(*)::int AS bad FROM inventory
       WHERE sold + reserved + (on_hand - reserved) <> initial_qty
          OR on_hand < reserved
          OR on_hand - reserved < safety_stock`,
    );
    expect(rows[0].bad).toBe(0);
  });

  it('writes a SEED ledger row per stock row that replays to on_hand (I5)', async () => {
    const { rows } = await db.client.query(
      `SELECT count(*)::int AS bad FROM inventory i
       WHERE i.on_hand <> COALESCE((SELECT sum(qty) FROM stock_ledger l
                                    WHERE l.sku = i.sku AND l.node_id = i.node_id AND l.type = 'SEED'), 0)`,
    );
    expect(rows[0].bad).toBe(0);
    expect(await count('stock_ledger')).toBe(await count('inventory'));
  });

  it('gives the same data for the same seed, so a reload is identical', async () => {
    const snapshot = async () =>
      (
        await db.client.query(
          `SELECT sku, node_id, initial_qty, safety_stock FROM inventory ORDER BY 1, 2`,
        )
      ).rows;
    const first = await snapshot();
    runSeed(db, '--seed 20261208');
    expect(await snapshot()).toEqual(first);
  });

  it.each(['hold-expiry', 'last-unit', 'fewest-shipments', 'safety-stock'])(
    'loads the %s fixture and replaces the previous data',
    async (name) => {
      runSeed(db, `--fixture ${name}`);
      expect(await count('nodes')).toBeLessThan(10);
      expect(await count('inventory')).toBeGreaterThan(0);
      expect(await count('stock_ledger')).toBe(await count('inventory'));
    },
  );

  it('the safety-stock fixture lets one hold succeed at S7 and refuses a second', async () => {
    runSeed(db, '--fixture safety-stock');
    const hold = `UPDATE inventory SET reserved = reserved + 1
                  WHERE sku = 'A' AND node_id = 'S7' AND on_hand - reserved - safety_stock >= 1`;
    expect((await db.client.query(hold)).rowCount).toBe(1);
    expect((await db.client.query(hold)).rowCount).toBe(0);
  });
});
