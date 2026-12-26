// Starts the public demo inside one container (see deploy/README.md):
//   1. apply new migrations; 2. load fresh demo data; 3. start the mock provider and both API
//   replicas; 4. open the public port; 5. keep a trickle of orders going so the dashboard is alive.
// It also restarts any part that dies. It drives the API over HTTP like any other client.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire('/app/harness/dist/');
const { Client } = require('pg');
const { generateDataset } = require('/app/harness/dist/data-generator/src/dataset.js');
const { loadData } = require('/app/harness/dist/data-generator/src/load.js');

const { DATABASE_URL, PORT = '10000' } = process.env;
const SEED = 20261208;
const APIS = ['http://127.0.0.1:3001', 'http://127.0.0.1:3002'];
const PROVIDER = 'http://127.0.0.1:4000';
const FIRST_ORDERS = Number(process.env.DEMO_FIRST_ORDERS ?? 60);
const ORDER_EVERY_MS = Number(process.env.DEMO_ORDER_EVERY_MS ?? 20_000);
const MODE_RESET_MS = 5 * 60_000;

const log = (msg, extra = {}) => console.log(JSON.stringify({ msg, ...extra }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = new Map();
let stopping = false;

/** Runs a long-lived part of the stack and restarts it if it dies. */
function keepRunning(name, cmd, args, env = {}, cwd = '/app') {
  const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: 'inherit' });
  children.set(name, child);
  child.on('error', (err) => log('could not start', { name, error: err.message }));
  child.on('exit', (code, signal) => {
    if (stopping) return;
    log('part died, restarting', { name, code, signal });
    setTimeout(() => !stopping && keepRunning(name, cmd, args, env, cwd), 1000);
  });
}

async function shutDown() {
  if (stopping) return;
  stopping = true;
  const exits = [...children.values()]
    .filter((c) => c.exitCode === null && c.signalCode === null)
    .map((c) => new Promise((r) => c.once('exit', r)));
  for (const c of children.values()) c.kill('SIGTERM');
  await Promise.race([Promise.all(exits), sleep(5000)]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutDown());
process.on('SIGINT', () => void shutDown());

/** Starting the Prisma CLI is slow on a tiny CPU, so only do it when something is not applied. */
async function migrate(client) {
  const wanted = readdirSync('/app/migrate/prisma/migrations', { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const table = await client.query(`SELECT to_regclass('_prisma_migrations') AS t`);
  if (table.rows[0].t) {
    const done = await client.query(
      `SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
    );
    const applied = new Set(done.rows.map((r) => r.migration_name));
    if (wanted.every((m) => applied.has(m))) return log('migrations are up to date');
  }
  log('applying migrations');
  await new Promise((resolve, reject) => {
    const p = spawn('node', ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
      cwd: '/app/migrate',
      stdio: 'inherit',
    });
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`migrate exited ${code}`))));
  });
}

async function waitFor(url) {
  for (;;) {
    const ok = await fetch(url, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
    if (ok) return;
    await sleep(500);
  }
}

/** The Allocation screen shows this file's time as "run written"; a build would reset it. */
function restoreReportTime() {
  try {
    const at = new Date(JSON.parse(readFileSync('/app/reports/demo-summary.json', 'utf8')).ranAt);
    utimesSync('/app/reports/allocation-bench.json', at, at); // written by the same demo run
  } catch (err) {
    log('report time not restored', { error: err.message });
  }
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];

async function placeOrder(data, n) {
  const customer = pick(data.customers);
  const skus = new Set(Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => pick(data.products).sku));
  try {
    const res = await fetch(`${APIS[n % APIS.length]}/api/v1/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(),
        'X-Client-Id': 'demo-shopper',
      },
      body: JSON.stringify({
        customerId: customer.id,
        location: { lat: customer.lat, lng: customer.lng },
        items: [...skus].map((sku) => ({ sku, quantity: 1 })),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    await res.arrayBuffer();
    return res.status;
  } catch (err) {
    return err.name;
  }
}

async function shoppers(data) {
  const answers = {};
  for (let n = 0; n < FIRST_ORDERS && !stopping; n++) {
    const status = await placeOrder(data, n);
    answers[status] = (answers[status] ?? 0) + 1;
  }
  log('first orders placed', { answers });
  for (let n = 0; !stopping; n++) {
    await sleep(ORDER_EVERY_MS);
    await placeOrder(data, n);
  }
}

/** A visitor may leave the provider in a failing mode. The next visitor should not find it broken. */
async function resetProviderMode() {
  let since = null;
  for (;;) {
    await sleep(15_000);
    try {
      const { mode } = await (await fetch(`${PROVIDER}/health`)).json();
      if (mode === 'random') since = null;
      else if (since === null) since = Date.now();
      else if (Date.now() - since > MODE_RESET_MS) {
        await fetch(`${PROVIDER}/admin/mode`, { method: 'PUT', body: '{"mode":"random"}' });
        since = null;
        log('provider mode set back to random', { was: mode });
      }
    } catch {
      /* the provider is restarting; try again on the next pass */
    }
  }
}

async function main() {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
  // Loading the demo data empties every table first, so it must be asked for by name.
  if (process.env.DEMO_RESET_ON_START !== 'true')
    throw new Error('set DEMO_RESET_ON_START=true: this container erases DATABASE_URL on every start');

  restoreReportTime();
  const data = generateDataset(SEED);
  const client = new Client({ connectionString: DATABASE_URL, connectionTimeoutMillis: 30_000 });
  await client.connect();
  try {
    await migrate(client);
    // The mock provider forgets its charges when the container stops, so orders from an earlier
    // run would no longer match it. Starting both from zero keeps them consistent.
    await loadData(client, data, `seed:${SEED}`);
    await client.query('DELETE FROM replica_heartbeats');
  } finally {
    await client.end();
  }
  log('demo data loaded');

  const small = { NODE_OPTIONS: '--max-old-space-size=96' };
  keepRunning('mock-payment', 'node', ['harness/dist/mock-payment/src/server.js'], {
    ...small,
    PORT: '4000',
    TEST_MODE: 'true',
  });
  for (const [i, replica] of ['R1', 'R2'].entries())
    keepRunning(replica, 'node', ['api/dist/main.js'], {
      ...small,
      PORT: String(3001 + i),
      REPLICA_ID: replica,
      PAYMENT_URL: PROVIDER,
      REPORTS_DIR: '/app/reports',
      TEST_MODE: 'false',
    });
  await Promise.all([`${PROVIDER}/health`, ...APIS.map((a) => `${a}/ready`)].map(waitFor));

  // Last, so the host sends no visitor here before everything can answer.
  writeFileSync(
    '/tmp/nginx.conf',
    readFileSync('/app/deploy/nginx.conf', 'utf8').replace('listen __PORT__', `listen ${Number(PORT)}`),
  );
  keepRunning('nginx', 'nginx', ['-c', '/tmp/nginx.conf']);
  log('live', { port: Number(PORT) });

  void shoppers(data);
  void resetProviderMode();
}

main().catch((err) => {
  log('start failed', { error: err.message });
  for (const c of children.values()) c.kill('SIGKILL');
  process.exit(1);
});
