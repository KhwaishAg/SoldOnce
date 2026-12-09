# SoldOnce

An inventory reservation, checkout and fulfilment allocation engine for a flash sale: stock in
5 warehouses and 200 stores, 50 scarce SKUs, two API replicas, and a payment provider that
sometimes times out. It is built to never oversell, never lose or double-apply money or stock
(even when a replica is killed with `kill -9` mid-checkout), release abandoned carts on its own,
and ship each order in the fewest shipments.

The design and its reasoning are in [docs/DESIGN.md](docs/DESIGN.md).

## Run it

You need Docker (with Compose) and Node.js 22 or later. No `.env` file is needed.

```bash
docker compose up --build
```

This starts PostgreSQL 16, runs the migrations, starts the mock payment provider, two API
replicas (`api1`, `api2`), the dashboard, and nginx in front of them all. Everything listens on
`127.0.0.1` only.

| Address | What |
|---|---|
| http://localhost:8080 | The dashboard, and the API under `/api` (nginx, round robin over both replicas) |
| http://localhost:3001, :3002 | Each replica directly (used by the harness for `/metrics`) |
| http://localhost:4000 | The mock payment provider |
| localhost:5433 | PostgreSQL (user `soldonce`, password `soldonce-local`) |

Quick check: `curl localhost:8080/health` answers from R1 and R2 in turn; `curl localhost:8080/ready`
checks the database.

### The whole proof in one command

```bash
npm run demo
```

It takes about 8 to 9 minutes and does everything below against the real stack, then writes its
reports to [harness/reports/](harness/reports/):

1. Runs 200 small random allocation cases and 100 "trap" cases through the real API, and
   compares the shipments with nearest-node-per-line, set-cover greedy and exhaustive search.
2. Loads the flash-sale data: 205 nodes, 50 SKUs, 1,200 sellable units (fixed seed).
3. Sends 200 reservations per second for 15 s on their own, then 5,000 cart checkouts from
   200 clients through nginx. About 5% of checkouts are resent with the same key. The provider
   is in random mode: 80% success, 15% decline, 5% timeout.
4. Kills `api1` with SIGKILL during the checkout storm.
5. Waits until reserved stock is 0 and every saga has settled (limit 6 minutes).
6. Replays 500 random checkout keys with the same body.
7. Runs the independent invariant checker (I1 to I9) and exits non-zero if anything failed.

### Results of the committed run

From [harness/reports/demo-summary.md](harness/reports/demo-summary.md). These numbers come from
one run on a laptop and will differ on other machines.

| Check | Result |
|---|---|
| Oversell | None: 1,056 units sold of 1,200 sellable; I1 to I9 all pass |
| Replica killed mid-run | `api2` took over 27 sagas; no client was left without an answer |
| Reserved stock after the load stopped | 0 after 264 s (limit 360 s; abandoned carts expire at 5 min) |
| Expiry lag | at most 1 s after `expires_at` (target 5 s) |
| Replay | 500 of 500 identical responses; 780 orders before and after |
| Money | 645 confirmed orders, 645 charges at the provider, 26 voided, none charged twice |
| Checkout answers | 699 confirmed (201, counting same-key retries), 50 payment unknown (202), 127 declined (402), 4,124 out of stock (409); no 409 for "still in progress", no 422, no client gave up |
| Split shipments, 200 random orders | nearest node per line 82.5%, set-cover greedy 53.5%, ours 53.5%, exhaustive search 53.5% |
| Shipments, 100 trap orders | nearest node per line 2.99, set-cover greedy 2.98, **ours 1.99**, exhaustive 1.99 per order; ours used fewer than set-cover in 99 of 100 |
| Allocation search time | average 0.21 ms, maximum 4.0 ms (budget 50 ms); matched exhaustive search in all 300 |
| Checkout latency during the storm | p50 720 ms, p95 2.2 s, p99 2.9 s |
| Reservation latency at 200/s, alone | p50 280 ms, p95 363 ms (target 200 ms: not met, see limits) |
| Peak requests in flight | 112 on api1, 114 on api2 |

**Why 1,056 of 1,200 units sold.** Demand was far bigger than stock (5,000 checkouts for 1,200
units), so 144 unsold units are not lost sales of available stock. The demo measures where they
were: 136 came back to stock after the load had already stopped, with nobody left to buy them:
135 from carts abandoned in the reservation scenario (they expire 5 minutes after they were made)
and 1 from a checkout undone after an unknown payment turned out not to be charged. The other 8
were already back in stock before the load ended; the demo does not trace them further (most
likely they were released by declined payments after the last order that wanted those SKUs).

**Where the search beats greedy.** On small random orders, set-cover greedy usually already finds
the fewest shipments, so both tie with exhaustive search. The trap set is built so that greedy goes
wrong: a nearby node stocks four of the six lines, greedy takes it first because it covers the
most units, and then needs two more nodes, while the real optimum is two other nodes that split
the lines between them. Case 0 is the brief's worked example (W1 + S7 versus W2).

## Completion levels

How each item of the brief's completion levels is met, and where the evidence is.

| Level | Item | Status and evidence |
|---|---|---|
| 1 | Reserve with expiry, zero oversell on two replicas | Done. Concurrency tests across two app instances (last unit, 100 requests for 10 units, overlapping carts, two sweepers), 20 runs in a row; the demo sold 1,056 of 1,200 units with I1 to I9 holding |
| 1 | Checkout saga with undo on decline | Done. A decline releases the stock in the same transaction as the state change; tested, and 127 declines in the demo |
| 1 | Idempotency keys on every write | Done. Every `POST` needs `Idempotency-Key`; 500 of 500 replays identical, 100 concurrent duplicates make one order |
| 2 | Correct handling of payment "unknown" | Done. `PAYMENT_UNKNOWN` keeps the stock held and reconciliation asks the provider; tested for a timeout that charged, one that did not, a late charge before and after the void, and a long outage |
| 2 | Allocation beats greedy on the harness split-shipment set | Done. Against the brief's greedy baseline (nearest node per line, the plan that picks W1 + S7): **53.5% split shipments against 82.5%** on 200 random orders, and 99% against 100% on 100 trap orders. Printed as a "Level 2 check" line in [harness/reports/allocation-bench.txt](harness/reports/allocation-bench.txt) |
| 2 | Recovers after `kill -9` with no leaked reservations | Done. A real SIGKILL at each of the six crash points in the tests; in the demo `api1` was killed mid-run and reserved stock was 0 after 264 s |
| 3 | Hot-SKU handling with measured throughput gain | Built and measured, **no gain, so it is off**. A queue per SKU (`HOT_SKU_QUEUE=true`, a PostgreSQL advisory lock per SKU) removed every lost race (836 to 0) but cut throughput by 16.5% (222 to 185 requests/s), because PostgreSQL's row locks already queue writers on each stock row. Measured with `npm --prefix harness run bench:hot`; see [harness/reports/hot-sku.txt](harness/reports/hot-sku.txt) |
| 3 | Allocation explanation API ("why this node") | Done. `GET /api/v1/orders/{id}/allocation`; the reasons come from the comparisons the search really made (example below) |

**On set-cover greedy.** It ties ours on split rate, and it always will: if one node can ship the
whole order, that node also covers the most units, so set-cover greedy takes it too. Where the
two differ is the number of shipments when an order must split. The trap set shows it: ours
averaged 1.99 shipments per order against 2.98 for set-cover greedy, fewer in 99 of 100 orders.

**Explanation API**, for the brief's worked example (A, B and C; W1 at 10 km has A and B, S7 at
5 km has C, W2 at 40 km has all three). Real response, trimmed:

```json
{
  "algorithm": "bnb-v1", "optimal": true, "shipments": 1, "totalDistanceKm": 40,
  "selected": [{ "node": "W2", "reason": "covers all 3 lines in one shipment" }],
  "rejected": [{ "nodes": ["S7", "W1"], "reason": "2 shipments (nearest node per line)" }],
  "nodesExplored": 3, "durationMs": 1.587
}
```

## Test it

```bash
cd apps/api && npm ci && npm test     # 170 tests in 24 suites; needs Docker (each suite starts its own PostgreSQL)
cd harness && npm ci && npm test      # data generator and mock provider
cd apps/web && npm ci && npm test     # colour contrast of every text/background pair, both themes
```

The tests aim at what can go wrong, on real PostgreSQL:

- **Concurrency**: the last-unit race across two app instances, 100 requests for 10 units,
  overlapping multi-SKU carts, two sweepers on one hold, expiry against checkout, no false
  out-of-stock under contention. `npm run test:repeat` runs these 20 times in a row.
- **Money**: decline restores stock, a timeout is never guessed, a reference is charged at most
  once, late charges are voided, refunds happen before releases.
- **Recovery**: a real SIGKILL of an API process at each of the six crash points, then another
  instance finishes the saga; a stale worker cannot write after losing its lease.
- **Idempotency**: replay, a different body under the same key, 100 concurrent duplicates,
  hundreds of waiting duplicates without exhausting the connection pool.
- **Allocation**: the worked examples, 300 random cases against exhaustive search, the budget
  fallback, split rate against the greedy baseline.

## How it is built

```mermaid
flowchart LR
  K[k6 load, harness] --> N[nginx]
  U[Dashboard apps/web] --> N
  N --> A1[API replica R1]
  N --> A2[API replica R2]
  A1 --> DB[(PostgreSQL 16)]
  A2 --> DB
  A1 --> P[Mock payment provider]
  A2 --> P
  I[Invariant checker] -. reads .-> DB
  I -. reads charges .-> P
  C[Chaos: docker kill -9] -. kills .-> A1
```

Each replica runs the same code and keeps no state that matters in memory: the expiry sweeper
and the saga worker (reconciliation and crash recovery) run in both, and claim work with
`FOR UPDATE SKIP LOCKED` and leases in PostgreSQL.

| Folder | What |
|---|---|
| `apps/api/src` | NestJS API: `inventory`, `reservation`, `idempotency`, `checkout` (saga), `payment`, `allocation` (pure search), `workers`, `observability` |
| `apps/api/prisma/migrations` | SQL schema; invariants I1 to I3 are CHECK constraints, the stock ledger is append-only |
| `harness/` | Data generator, mock payment provider, k6 load, chaos, invariant checker, allocation benchmark, demo. It never imports application code. |
| `apps/web` | Operations dashboard (React). It only reads through the API, writes only through the same idempotent endpoints as any client, and never controls processes |

### API

| Method and path | Purpose |
|---|---|
| `POST /api/v1/reservations` | Hold a cart for 5 minutes |
| `GET /api/v1/reservations/{id}`, `POST .../{id}/release` | Read or release a hold |
| `POST /api/v1/checkout` | Check out a reservation, or cart lines directly |
| `GET /api/v1/orders`, `GET /api/v1/orders/{id}` | Orders, paged and filtered; one order |
| `GET /api/v1/orders/{id}/allocation` | Which nodes ship the order, and why (FR-10) |
| `GET /api/v1/sagas`, `GET /api/v1/sagas/{orderId}` | Saga list and step history |
| `GET /api/v1/inventory`, `POST /api/v1/inventory/adjustments` | Stock per SKU and node; operator adjustment |
| `GET /api/v1/summary`, `GET /api/v1/reports` | Totals, orders by state and replica heartbeats (cached 1 s); the harness's last reports |
| `GET /health`, `/ready`, `/metrics` | Operations (Prometheus format) |

Every `POST` needs an `Idempotency-Key` header; `X-Client-Id` scopes it (default `anonymous`).
Errors look like `{ "error": { "code": "OUT_OF_STOCK", "message": "...", "correlationId": "..." } }`.

### Seed data by hand

```bash
cd harness && npm ci
DATABASE_URL=postgres://soldonce:soldonce-local@localhost:5433/soldonce npm run seed
npm run seed -- --list                       # the worked-example fixtures
DATABASE_URL=... npm run seed -- --fixture fewest-shipments
```

## Dashboard

Open **http://localhost:8080** once `docker compose up` is running. It is an operator console for watching the system:

| Screen | What it shows |
|---|---|
| Overview | All stock as one bar (sold, held, sellable, safety), orders by state, unknown payments, each replica's heartbeat, and the last invariant check |
| Orders | Every order with state filters; each order's saga timeline, including a "recovered R1 to R2" marker after a crash, its lease, payment and allocation |
| Allocation | The plan drawn on a map: the nearest-per-line plan collapses into the chosen one; reasons for every rejected plan; the benchmark comparison |
| Stock | Every SKU at every node, its append-only ledger, and operator adjustments |
| Reservations | Holds with live countdowns on the database clock, and release |
| Chaos lab | The provider's mode, the commands to run (kill a replica, the demo, the invariant check), the last run's results and live activity |

To watch it work, open it and run `npm run demo` in another terminal: orders stream in, `api1`
is killed about 50 s in, the Overview shows it stop responding, and saga timelines show the
takeover. Light, dark and system themes; it respects reduced motion. To work on the dashboard itself,
`cd apps/web && npm ci && npm run dev` serves it with live reload on http://localhost:5173.

## Known limits

- **Reservation latency** at 200 requests/s was p95 363 ms in the committed run (580 to 912 ms in
  earlier ones) against a 200 ms target, on a laptop running other containers too. The likely limit is the 20-connection pool per replica and the
  single PostgreSQL; it has not been profiled yet.
- **One PostgreSQL** is the single source of truth. If it is down, the API fails closed and the
  workers resume when it returns; there is no replica or failover.
- **A long provider outage keeps stock held.** After 8 failed reconciliation tries a payment
  goes to `NEEDS_REVIEW`; its stock stays held and reconciliation keeps retrying, by design.
- **No authentication.** `X-Client-Id` is trusted, so anonymous clients share one key space.
- **Allocation** searches the 64 nearest useful nodes within 50 ms. Bigger cases return the best
  plan found (or set-cover greedy) marked `optimal: false`.
- **Metrics** counters live in each replica's memory and reset when it restarts; values that must
  be exact (reserved units, open unknown payments) are read from the database at scrape time.
- **The mock provider** keeps its records in memory; restarting its container forgets them.
- **Hot-SKU handling** does not raise throughput here: the per-SKU queue was built and measured
  (no lost races, but 16.5% fewer requests per second), so it is off by default. Sharded counters
  were not tried.

## With another week

1. Profile the reservation path under load (pool size, statement count per hold, a single
   multi-row conditional update) and get p95 under 200 ms.
2. Try sharded stock counters for hot SKUs (the per-SKU queue removed lost races but cost
   throughput) and keep them only if throughput improves with all invariants holding.
3. A PostgreSQL restart in the chaos suite, and a run with both replicas restarted in turn.
4. Retention for idempotency records and the ledger, and alerts on `NEEDS_REVIEW`.
