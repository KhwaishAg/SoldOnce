import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { runAllocationBench, summariseBench } from '../bench/src/allocation';
import { compose, killReplica, ROOT, startReplica } from '../chaos/docker';
import { generateDataset } from '../data-generator/src/dataset';
import { loadData } from '../data-generator/src/load';
import { checkInvariants, summarise } from '../invariants/src/check';
import { buildPlan } from '../load/src/plan';
import { replay } from '../load/src/replay';

/**
 * `npm run demo`: the whole proof in one command, against the real Docker Compose stack.
 *  1. start everything; 2. allocation benchmark; 3. load the flash-sale data;
 *  4. 5,000 checkouts plus 200 reservations/s through nginx, SIGKILL one replica mid-run;
 *  5. wait until reserved stock is 0 (at most 6 minutes); 6. replay 500 keys;
 *  7. independent invariant check. Every report is written to harness/reports/.
 */

const env = (name: string, fallback: string) => process.env[name] ?? fallback;
const CHECKOUTS = Number(env('DEMO_CHECKOUTS', '5000'));
// The checkout storm starts at 17 s (after the reservation scenario); kill a replica inside it.
const KILL_AFTER_S = Number(env('DEMO_KILL_AFTER_S', '32'));
const SETTLE_MAX_S = Number(env('DEMO_SETTLE_MAX_S', '360'));
const BENCH_CASES = Number(env('DEMO_BENCH_CASES', '200'));
const TRAP_CASES = Number(env('DEMO_TRAP_CASES', '100'));
const BASE = 'http://localhost:8080';
const PROVIDER = 'http://localhost:4000';
const REPLICAS = { api1: 'http://localhost:3001', api2: 'http://localhost:3002' } as const;
const REPORTS = path.join(__dirname, '..', 'reports');
const SEED = 20261208;

/** The same defaults as docker-compose.yml, overridden by .env when there is one. */
function databaseUrl(): string {
  const file = path.join(ROOT, '.env');
  const vars: Record<string, string> = existsSync(file)
    ? Object.fromEntries(
        readFileSync(file, 'utf8')
          .split(/\r?\n/)
          .filter((l) => l.includes('=') && !l.startsWith('#'))
          .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
      )
    : {};
  const user = vars.POSTGRES_USER ?? 'soldonce';
  const password = vars.POSTGRES_PASSWORD ?? 'soldonce-local';
  const db = vars.POSTGRES_DB ?? 'soldonce';
  return `postgres://${user}:${password}@localhost:${vars.POSTGRES_HOST_PORT ?? 5433}/${db}`;
}

const t0 = Date.now();
const log = (msg: string) =>
  console.log(`[demo +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url: string, timeoutS: number) {
  const until = Date.now() + timeoutS * 1000;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error(`${url} did not come up`);
}

async function provider(method: string, p: string, body?: object) {
  const res = await fetch(`${PROVIDER}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`provider ${p}: ${res.status}`);
}

/** Polls both replicas' /metrics, keeping the highest values seen (a killed replica loses its memory). */
function startMetricsPoller() {
  const peak: Record<string, number> = { api1: 0, api2: 0 };
  const recoveries: Record<string, number> = { api1: 0, api2: 0 };
  let combinedPeak = 0;
  const read = (text: string, name: string) =>
    Number(new RegExp(`^${name} (\\d+(?:\\.\\d+)?)`, 'm').exec(text)?.[1] ?? 0);
  const timer = setInterval(async () => {
    let now = 0;
    for (const [name, url] of Object.entries(REPLICAS)) {
      try {
        const text = await (
          await fetch(`${url}/metrics`, { signal: AbortSignal.timeout(800) })
        ).text();
        peak[name] = Math.max(peak[name], read(text, 'soldonce_http_requests_in_flight_peak'));
        recoveries[name] = Math.max(recoveries[name], read(text, 'soldonce_saga_recoveries_total'));
        now += read(text, 'soldonce_http_requests_in_flight');
      } catch {
        /* that replica is down */
      }
    }
    combinedPeak = Math.max(combinedPeak, now);
  }, 1000);
  return {
    stop: () => clearInterval(timer),
    result: () => ({
      perReplicaPeak: { ...peak },
      combinedSampledPeak: combinedPeak,
      recoveries: { ...recoveries },
    }),
  };
}

function runK6(): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(
      'docker',
      [
        'compose',
        '--profile',
        'load',
        'run',
        '--rm',
        'k6',
        'run',
        '--quiet',
        '/scripts/k6/checkout.js',
      ],
      {
        cwd: ROOT,
        stdio: 'inherit',
      },
    );
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

interface K6Metric {
  values: Record<string, number>;
}

async function main() {
  mkdirSync(REPORTS, { recursive: true });
  const dbUrl = databaseUrl();
  const failures: string[] = [];

  log('starting the stack: PostgreSQL, two API replicas, nginx, mock payment provider');
  compose('up -d --build');
  // nginx resolves the replicas' addresses when it starts; recreated replicas need a fresh nginx.
  compose('restart nginx');
  await waitFor(`${BASE}/ready`, 180);
  await waitFor(`${REPLICAS.api1}/health`, 60);
  await waitFor(`${REPLICAS.api2}/health`, 60);

  log(`allocation benchmark: ${BENCH_CASES} orders through the real API`);
  await provider('PUT', '/admin/mode', { mode: 'success' });
  const bench = await runAllocationBench({ baseUrl: BASE, databaseUrl: dbUrl, cases: BENCH_CASES });
  log(`allocation benchmark: ${TRAP_CASES} trap orders where greedy set cover goes wrong`);
  const trap = await runAllocationBench({
    baseUrl: BASE,
    databaseUrl: dbUrl,
    cases: TRAP_CASES,
    kind: 'trap',
    seed: 7000,
  });
  writeFileSync(
    path.join(REPORTS, 'allocation-bench.json'),
    JSON.stringify({ random: bench, trap }, null, 2),
  );
  const benchText = `${summariseBench(bench)}\n\n${summariseBench(trap)}\n`;
  writeFileSync(path.join(REPORTS, 'allocation-bench.txt'), benchText);
  console.log(benchText);
  if (!bench.ok) failures.push('allocation benchmark (random cases)');
  if (!trap.ok) failures.push('allocation benchmark (trap cases)');

  log('loading the flash-sale data: 205 nodes, 50 SKUs, 1,200 sellable units');
  const db = new Client({ connectionString: dbUrl });
  await db.connect();
  await loadData(db, generateDataset(SEED), `seed:${SEED}`);
  await provider('POST', '/admin/reset');
  await provider('PUT', '/admin/mode', { mode: 'random' }); // 80% success, 15% decline, 5% timeout
  const plan = buildPlan({
    seed: SEED,
    checkouts: CHECKOUTS,
    duplicateShare: 0.05,
    reservations: 3000,
    abandonShare: 0.02,
  });
  mkdirSync(path.join(__dirname, '..', 'load', 'out'), { recursive: true });
  writeFileSync(path.join(__dirname, '..', 'load', 'out', 'plan.json'), JSON.stringify(plan));

  log(
    `load: ${plan.checkouts.length} checkouts (${new Set(plan.checkouts.map((c) => c.key)).size} distinct keys) and 200 reservations/s for 15 s`,
  );
  const poller = startMetricsPoller();
  const loadStarted = Date.now();
  let killedAt: number | null = null;
  const killer = setTimeout(() => {
    log('CHAOS: SIGKILL api1 (kill -9), mid-run');
    killReplica('api1');
    killedAt = Date.now();
  }, KILL_AFTER_S * 1000);
  const k6Exit = await runK6();
  clearTimeout(killer);
  const loadStopped = Date.now();
  log(`load finished in ${((loadStopped - loadStarted) / 1000).toFixed(1)} s (k6 exit ${k6Exit})`);
  if (killedAt === null) failures.push('the replica was never killed (the load ended too early)');

  log(`waiting for reserved stock to reach 0 and every saga to settle (at most ${SETTLE_MAX_S} s)`);
  let zeroAfterS: number | null = null;
  for (;;) {
    const { rows } = await db.query(
      `SELECT (SELECT COALESCE(sum(reserved), 0) FROM inventory)::int AS reserved,
              (SELECT count(*) FROM sagas WHERE state NOT IN ('CONFIRMED','PAYMENT_DECLINED','FAILED'))::int AS running`,
    );
    const waited = (Date.now() - loadStopped) / 1000;
    if (rows[0].reserved === 0 && rows[0].running === 0) {
      zeroAfterS = Number(waited.toFixed(1));
      break;
    }
    if (waited > SETTLE_MAX_S) break;
    if (Math.round(waited) % 30 === 0)
      log(`  still reserved: ${rows[0].reserved} units, running sagas: ${rows[0].running}`);
    await sleep(1000);
  }
  if (zeroAfterS === null)
    failures.push(`reserved stock was not 0 within ${SETTLE_MAX_S} s of the load stopping`);
  else log(`reserved stock is 0, ${zeroAfterS} s after the load stopped`);

  // Why not every sellable unit sold: stock that came back after demand had stopped.
  const returned = await db.query(
    `SELECT CASE WHEN r.status = 'EXPIRED' THEN 'expired carts'
                 WHEN o.status = 'PAYMENT_DECLINED' THEN 'declined payments'
                 WHEN o.status = 'FAILED' THEN 'undone checkouts'
                 ELSE 'released holds' END AS cause,
            sum(l.qty)::int AS units
     FROM stock_ledger l
     JOIN reservations r ON l.reference_id = r.id::text
     LEFT JOIN orders o ON o.reservation_id = r.id
     WHERE l.type = 'RELEASE' AND l.created_at > to_timestamp($1::float8 / 1000)
     GROUP BY 1 ORDER BY 2 DESC`,
    [loadStopped],
  );
  const lag = await db.query(
    `SELECT max(EXTRACT(EPOCH FROM l.created_at - r.expires_at))::float8 AS max_lag, count(*)::int AS expired
     FROM reservations r JOIN stock_ledger l ON l.reference_id = r.id::text AND l.type = 'RELEASE'
     WHERE r.status = 'EXPIRED'`,
  );
  const conflicts = await db.query(
    `SELECT count(*)::int AS n FROM saga_steps WHERE from_state = to_state`,
  );

  log('restarting api1');
  startReplica('api1');
  await waitFor(`${REPLICAS.api1}/health`, 120);
  compose('restart nginx');
  await waitFor(`${BASE}/ready`, 60);
  poller.stop();

  log('replay: 500 random checkout keys with the same body');
  const rep = await replay({ plan, baseUrl: BASE, databaseUrl: dbUrl, sample: 500 });
  writeFileSync(path.join(REPORTS, 'replay.json'), JSON.stringify(rep, null, 2));
  if (!rep.ok) failures.push('replay');

  log('independent invariant check (I1-I9)');
  const inv = await checkInvariants({
    databaseUrl: dbUrl,
    providerUrl: PROVIDER,
    maxWaitMs: 60000,
  });
  writeFileSync(path.join(REPORTS, 'invariants.json'), JSON.stringify(inv, null, 2));
  writeFileSync(path.join(REPORTS, 'invariants.txt'), `${summarise(inv)}\n`);
  console.log(summarise(inv));
  if (!inv.ok) failures.push('invariants');
  await db.end();

  const k6 = JSON.parse(readFileSync(path.join(REPORTS, 'k6-summary.json'), 'utf8')) as {
    metrics: Record<string, K6Metric>;
  };
  const m = (name: string) => k6.metrics[name]?.values ?? {};
  const count = (name: string) => m(name).count ?? 0;
  const lat = (name: string) => ({
    p50: Number((m(name).med ?? 0).toFixed(1)),
    p95: Number((m(name)['p(95)'] ?? 0).toFixed(1)),
    p99: Number((m(name)['p(99)'] ?? 0).toFixed(1)),
    max: Number((m(name).max ?? 0).toFixed(1)),
  });
  if (count('client_gave_up') > 0)
    failures.push(`${count('client_gave_up')} requests never got an answer`);
  const metricsResult = poller.result();

  const summary = {
    ranAt: new Date().toISOString(),
    ok: failures.length === 0,
    failures,
    load: {
      checkoutsSent: plan.checkouts.length,
      distinctKeys: new Set(plan.checkouts.map((c) => c.key)).size,
      durationS: Number(((loadStopped - loadStarted) / 1000).toFixed(1)),
      outcomes: {
        confirmed201: count('checkout_201_confirmed'),
        accepted202: count('checkout_202_accepted'),
        declined402: count('checkout_402_declined'),
        outOfStock409: count('checkout_409_out_of_stock'),
        stillInProgress409: count('checkout_409_in_progress'),
        checkoutFailed409: count('checkout_409_checkout_failed'),
        otherConflict409: count('checkout_409_other'),
        keyReused422: count('checkout_422_key_reused'),
        other: count('checkout_other_status'),
      },
      clientRetries: count('client_retries'),
      clientGaveUp: count('client_gave_up'),
      httpRequests: count('http_reqs'),
      checkoutLatencyMs: lat('checkout_ms'),
      reservationLatencyMs: lat('reserve_ms'),
      peakInFlight: metricsResult,
    },
    chaos: {
      killed: 'api1',
      killedAfterS: killedAt ? Number(((killedAt - loadStarted) / 1000).toFixed(1)) : null,
      sagaRecoverySteps: conflicts.rows[0].n,
    },
    settle: { reservedZeroAfterLoadStopS: zeroAfterS, limitS: SETTLE_MAX_S },
    expiry: {
      expiredHolds: lag.rows[0].expired,
      maxLagS: lag.rows[0].max_lag === null ? null : Number(lag.rows[0].max_lag.toFixed(2)),
    },
    replay: {
      sampled: rep.sampled,
      identical: rep.identical,
      ordersBefore: rep.ordersBefore,
      ordersAfter: rep.ordersAfter,
    },
    invariants: {
      ok: inv.ok,
      settled: inv.settled,
      results: inv.invariants.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.id}`),
      totals: inv.totals,
    },
    unsold: {
      sellableAtStart: inv.totals.sellable_at_start,
      sold: inv.totals.units_sold,
      unsold: inv.totals.sellable_at_start - inv.totals.units_sold,
      returnedAfterLoadStopped: Object.fromEntries(returned.rows.map((r) => [r.cause, r.units])),
    },
    allocation: {
      random: {
        cases: bench.cases,
        splitRate: bench.splitRate,
        optimal: bench.ours.optimal,
        matchedExhaustive: bench.ours.matchedExhaustiveWhenOptimal,
        fewerThan: bench.oursFewerShipmentsThan,
      },
      trap: {
        cases: trap.cases,
        splitRate: trap.splitRate,
        avgShipments: trap.avgShipments,
        fewerThan: trap.oursFewerShipmentsThan,
        moreThan: trap.oursMoreShipmentsThan,
        matchedExhaustive: trap.ours.matchedExhaustiveWhenOptimal,
      },
    },
  };
  writeFileSync(path.join(REPORTS, 'demo-summary.json'), JSON.stringify(summary, null, 2));
  writeFileSync(path.join(REPORTS, 'demo-summary.md'), markdown(summary));
  log(summary.ok ? 'DEMO PASSED' : `DEMO FAILED: ${failures.join('; ')}`);
  process.exit(summary.ok ? 0 : 1);
}

// The summary object is built a few lines above in main(); typing it twice adds nothing.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function markdown(s: any): string {
  const l = s.load;
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  return `# SoldOnce demo run

Ran at ${s.ranAt}. Result: **${s.ok ? 'PASS' : 'FAIL'}**${s.failures.length ? ` (${s.failures.join('; ')})` : ''}.
Every number below comes from this run; nothing is estimated.

## Load (through nginx, two replicas)

| | |
|---|---|
| Checkouts sent | ${l.checkoutsSent} (${l.distinctKeys} distinct keys; the rest are same-key retries) |
| Duration | ${l.durationS} s |
| Outcomes | ${l.outcomes.confirmed201} confirmed (201), ${l.outcomes.accepted202} accepted with payment unknown (202), ${l.outcomes.declined402} declined (402), ${l.outcomes.outOfStock409} out of stock (409), ${l.outcomes.stillInProgress409} still in progress after retries (409), ${l.outcomes.checkoutFailed409} undone after a payment problem (409), ${l.outcomes.otherConflict409} other 409, ${l.outcomes.keyReused422} key reused (422), ${l.outcomes.other} other |
| Client retries with the same key | ${l.clientRetries} (gave up: ${l.clientGaveUp}) |
| Checkout latency | p50 ${l.checkoutLatencyMs.p50} ms, p95 ${l.checkoutLatencyMs.p95} ms, p99 ${l.checkoutLatencyMs.p99} ms, max ${l.checkoutLatencyMs.max} ms |
| Reservation latency (200/s) | p50 ${l.reservationLatencyMs.p50} ms, p95 ${l.reservationLatencyMs.p95} ms, p99 ${l.reservationLatencyMs.p99} ms |
| Peak requests in flight | api1 ${l.peakInFlight.perReplicaPeak.api1}, api2 ${l.peakInFlight.perReplicaPeak.api2} (each replica's own peak); ${l.peakInFlight.combinedSampledPeak} at once across both, sampled every second |

## Chaos

${s.chaos.killed} was killed with SIGKILL ${s.chaos.killedAfterS} s into the load. Saga takeovers recorded: ${s.chaos.sagaRecoverySteps}.
Reserved stock reached 0 **${s.settle.reservedZeroAfterLoadStopS ?? 'never'} s** after the load stopped (limit ${s.settle.limitS} s).
Expired holds released by the sweeper: ${s.expiry.expiredHolds}; maximum expiry lag ${s.expiry.maxLagS ?? '-'} s.

## Replay

${s.replay.identical} of ${s.replay.sampled} replayed keys returned identical responses. Orders before: ${s.replay.ordersBefore}, after: ${s.replay.ordersAfter}.

## Invariants (independent checker)

Settled: ${s.invariants.settled ? 'yes' : 'no'}. ${s.invariants.results.join(', ')}.
Totals: ${Object.entries(s.invariants.totals)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')}.

## Why not every unit sold

${s.unsold.sold} of ${s.unsold.sellableAtStart} sellable units sold; ${s.unsold.unsold} did not.
After the load stopped, ${Object.values(s.unsold.returnedAfterLoadStopped).reduce((a: number, b: unknown) => a + Number(b), 0)} units came back to stock with nobody left to buy them: ${
    Object.entries(s.unsold.returnedAfterLoadStopped)
      .map(([k, v]) => `${v} from ${k}`)
      .join(', ') || 'none'
  }.

## Allocation, ${s.allocation.random.cases} small random orders through the real API

Split-shipment rate: per-line greedy ${pct(s.allocation.random.splitRate.perLineGreedy)}, set-cover greedy ${pct(s.allocation.random.splitRate.setCoverGreedy)}, **ours ${pct(s.allocation.random.splitRate.ours)}**, exhaustive ${pct(s.allocation.random.splitRate.exhaustive)}.
**Level 2 check:** split-shipment rate ${pct(s.allocation.random.splitRate.ours)} against the brief's greedy baseline (nearest node per line) ${pct(s.allocation.random.splitRate.perLineGreedy)}: strictly below, ${s.allocation.random.splitRate.ours < s.allocation.random.splitRate.perLineGreedy ? 'yes' : 'no'}.
Proved optimal in ${s.allocation.random.optimal} orders; matched exhaustive search in ${s.allocation.random.matchedExhaustive} of them.

## Allocation, ${s.allocation.trap.cases} trap orders where greedy set cover goes wrong

Split-shipment rate: per-line greedy ${pct(s.allocation.trap.splitRate.perLineGreedy)}, set-cover greedy ${pct(s.allocation.trap.splitRate.setCoverGreedy)}, **ours ${pct(s.allocation.trap.splitRate.ours)}**, exhaustive ${pct(s.allocation.trap.splitRate.exhaustive)}.
Average shipments: per-line greedy ${s.allocation.trap.avgShipments.perLineGreedy}, set-cover greedy ${s.allocation.trap.avgShipments.setCoverGreedy}, **ours ${s.allocation.trap.avgShipments.ours}**, exhaustive ${s.allocation.trap.avgShipments.exhaustive}.
Ours used fewer shipments than set-cover greedy in ${s.allocation.trap.fewerThan.setCoverGreedy} orders and than per-line greedy in ${s.allocation.trap.fewerThan.perLineGreedy}; more than either in ${s.allocation.trap.moreThan.setCoverGreedy + s.allocation.trap.moreThan.perLineGreedy}. Matched exhaustive search in ${s.allocation.trap.matchedExhaustive}.
`;
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
