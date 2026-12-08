import { INestApplication } from '@nestjs/common';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startMigratedDb, TestDb } from '../helpers/db';
import { createApp, http, reserve } from '../helpers/app';
import { seedStock } from '../helpers/stock';
import { Heartbeat } from '../../src/workers/heartbeat';

describe('dashboard read endpoints (real PostgreSQL)', () => {
  let db: TestDb;
  let r1: INestApplication;
  let r2: INestApplication;
  const reports = mkdtempSync(path.join(tmpdir(), 'reports-'));

  beforeAll(async () => {
    db = await startMigratedDb();
    process.env.REPORTS_DIR = reports;
    r1 = await createApp(db.url, { replicaId: 'R1' });
    r2 = await createApp(db.url, { replicaId: 'R2' });
    await seedStock(db.client, {
      nodes: [{ id: 'W1', km: 5 }],
      rows: [{ sku: 'A', node: 'W1', initial: 10, safety: 2 }],
    });
  });
  afterAll(async () => {
    delete process.env.REPORTS_DIR;
    await Promise.all([r1?.close(), r2?.close()]);
    await db?.stop();
  });

  it('summarises stock so the bar segments add up to the initial stock', async () => {
    await reserve(r1, [{ sku: 'A', quantity: 3 }]).expect(201);
    await new Promise((r) => setTimeout(r, 1100)); // past the 1 s cache
    const s = (await http(r1).get('/api/v1/summary').expect(200)).body;
    expect(s.stock).toMatchObject({
      initial: 10,
      sold: 0,
      held: 3,
      safety: 2,
      sellable: 5,
      skus: 1,
      nodes: 1,
    });
    expect(s.stock.sold + s.stock.held + s.stock.safety + s.stock.sellable).toBe(s.stock.initial);
    expect(s.reservations).toEqual({ HELD: 1 });
    expect(Date.parse(s.generatedAt)).not.toBeNaN();
  });

  it('shows both replicas alive from their own heartbeats', async () => {
    await Promise.all([r1.get(Heartbeat).beat(false), r2.get(Heartbeat).beat(false)]);
    await new Promise((r) => setTimeout(r, 1100));
    const s = (await http(r2).get('/api/v1/summary').expect(200)).body;
    expect(
      s.replicas.map((x: { replica: string; alive: boolean }) => [x.replica, x.alive]),
    ).toEqual([
      ['R1', true],
      ['R2', true],
    ]);
  });

  it('marks a replica dead when its heartbeat stops', async () => {
    await db.client.query(
      `UPDATE replica_heartbeats SET last_seen = now() - interval '30 seconds' WHERE replica = 'R1'`,
    );
    await new Promise((r) => setTimeout(r, 1100));
    const s = (await http(r2).get('/api/v1/summary').expect(200)).body;
    const r1Row = s.replicas.find((x: { replica: string }) => x.replica === 'R1');
    expect(r1Row.alive).toBe(false);
    expect(r1Row.ageSeconds).toBeGreaterThan(25);
  });

  it('caches the summary for 1 s', async () => {
    const a = (await http(r1).get('/api/v1/summary')).body.generatedAt;
    const b = (await http(r1).get('/api/v1/summary')).body.generatedAt;
    expect(b).toBe(a);
  });

  it('serves the latest harness reports with the time they were written, or nothing', async () => {
    const empty = (await http(r1).get('/api/v1/reports').expect(200)).body;
    expect(empty).toMatchObject({ files: [], invariants: null, demo: null });
    writeFileSync(
      path.join(reports, 'invariants.json'),
      JSON.stringify({ ok: true, invariants: [{ id: 'I1', ok: true }] }),
    );
    const res = (await http(r1).get('/api/v1/reports').expect(200)).body;
    expect(res.files).toEqual(['invariants.json']);
    expect(res.invariants.content.ok).toBe(true);
    expect(Date.parse(res.invariants.writtenAt)).not.toBeNaN();
  });
});
