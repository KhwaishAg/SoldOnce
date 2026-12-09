# SoldOnce: Design

Khwaish Agarwala. Problem P1, omnichannel inventory reservation and allocation.

## 1. The hard core

1. **No oversell across two replicas, without a global lock.** I never read stock and then write it. Every change is one conditional `UPDATE ... WHERE on_hand - reserved - safety_stock >= q`, which locks only that (sku, node) row; a loser sees zero rows changed and gets `409`.
2. **A payment timeout is neither success nor failure.** It is its own state, `PAYMENT_UNKNOWN`. Stock stays held until the provider is asked what happened to that reference. I never guess.
3. **Allocation is set cover.** Nearest-node-per-line splits orders. I search plans of 1 node, then 2, with branch and bound on distance, inside a 50 ms budget.
4. **Recovery after `kill -9`.** All saga state is in PostgreSQL with a lease. Any replica's worker claims an expired lease and resumes from the stored state.

## 2. Components

```mermaid
flowchart TD
  C[Load harness / dashboard] --> N[nginx]
  N --> A[API replica R1]
  N --> B[API replica R2]
  A --> DB[(PostgreSQL 16)]
  B --> DB
  A --> P[Mock payment]
  B --> P
  H[harness: invariant checker] -. reads .-> DB
  H -. reads charges .-> P
  X[harness: chaos] -. docker kill .-> A
```

Replicas are stateless and identical. Each runs two workers: the expiry sweeper, and one saga worker that does both reconciliation and crash recovery (both mean "claim a saga with no live lease and run its next step"). The provider runs in its own container, so a killed replica cannot erase a charge. `harness/` never imports application code.

## 3. Data model and invariants

`inventory (sku, node_id)` holds `initial_qty, on_hand, reserved, sold, safety_stock`. Holds live on reservation lines at specific nodes; sagas carry `state, version, lease_owner, lease_until`; an append-only `stock_ledger` replays to the current stock.

Invariants: I1 `sold + reserved + free = initial`; I2 nothing negative; I3 `free >= safety_stock`; I4 reserved equals open holds; I5 the ledger replays to stock; I6 one charge per confirmed order; I7 allocated equals ordered; I8 every unrefunded charge has a confirmed order; I9 one key, at most one order. I1 to I3 are CHECK constraints; an independent checker reads PostgreSQL and the provider for all nine.

## 4. Consistency model

- Strong consistency in PostgreSQL at READ COMMITTED: correctness comes from conditional updates and row locks, not a stricter level.
- Rows are always locked in (sku, node_id) order, so carts cannot deadlock. A cart is held completely or not at all: up to 3 re-plans from a savepoint, then a final attempt that locks the rows first, so `409 OUT_OF_STOCK` means the stock is really gone.
- Database time decides every expiry and lease.
- Sagas instead of distributed transactions: no transaction is open across the provider call, and every step checks the saga `version`, so a replica that lost its lease changes nothing.

## 5. Checkout saga

1. One transaction: key (`IN_PROGRESS`), holds (when checkout gets cart lines), `HELD -> LOCKED`, order, payment reference, saga in `PAYMENT_PENDING` with a 20 s lease.
2. Charge, with no transaction open and a timeout shorter than the lease.
3. Record `PAID`, `PAYMENT_DECLINED` (stock released in the same transaction) or `PAYMENT_UNKNOWN`.
4. Allocate and move the holds in one transaction; if a move fails, keep the original holds, which are already valid.
5. Confirm: stock becomes sold, ledger rows are written, the response is stored under the key.

Unknown payments are reconciled by query: charged continues; declined compensates; not found after a grace period is voided first, so a late charge cannot land; unreachable after 8 tries becomes `NEEDS_REVIEW`, stock still held. Compensation refunds or voids, then releases; each step is idempotent, so a crash mid-way just resumes.

## 6. Idempotency

Every POST needs `Idempotency-Key`, scoped by `X-Client-Id` and route, written in the same transaction as the effect. A different body gives `422`; a replay returns the stored status and body. A duplicate checkout polls up to 10 s for the stored answer, else `409 REQUEST_IN_PROGRESS`. A checkout that loses its lease stores a `202`, so replays always match. Duplicates on one replica wait in memory, not on a database connection. Because every POST is idempotent, nginx may retry a POST on the other replica when one dies.

## 7. Allocation and its cost

Fewest nodes first, then shortest total haversine distance. The search prunes a partial plan when the remaining slots cannot cover what is left, or when its distance already exceeds the best plan, and never drops a node only because a nearer one stocks more. It considers the 64 nearest useful nodes; over budget or over that limit it returns the best plan found, else set-cover greedy, else the existing holds, marked `optimal: false`. `GET /orders/{id}/allocation` explains the choice from the comparisons the search really made.

Measured through the API: 0.21 ms on average, and it matched exhaustive search in all 300 benchmark orders. Split-shipment rate 53.5% against 82.5% for nearest-node-per-line. On 100 "trap" orders, built so greedy set cover takes the wrong first node, it averaged 1.99 shipments against 2.98.

## 8. How I test it, and results

Concurrency tests on real PostgreSQL with two app instances, 20 runs in a row; a real SIGKILL at each of six crash points; the harness. The committed run: 5,000 checkouts in 59 s, `api1` killed mid-run and 27 sagas taken over, reserved stock 0 after 264 s, 500 of 500 replays identical, I1 to I9 passing.

## 9. Failure modes

| Failure | What happens |
|---|---|
| Last-unit race | Conditional update: one wins, the other gets 409 |
| Replica dies mid-saga | Lease expires; the other replica claims it with `SKIP LOCKED` and resumes |
| Dies during the payment call | Recovery queries the provider first; if it never saw the reference, it charges again with the same reference (charged at most once) |
| Replica stalls past its lease | The new owner bumps the version; every late write fails |
| Provider down for long | `NEEDS_REVIEW`, stock held (a known limit) |
| Expiry against checkout | Both conditional on `HELD`; exactly one wins |
| Database down | Fail closed; `/ready` is 503; workers resume |

## 10. What I left out, and why

No authentication, no Redis or Kafka (row locks and `SKIP LOCKED` suffice), no partial fulfilment, no SERIALIZABLE (retry storms, no extra safety). I measured a hot-SKU queue per SKU: it removed every lost race but cut throughput by 16.5%, because row locks already queue writers, so it is off. Remaining risks: a long provider outage keeps stock held, and reservation p95 at 200 requests/s was 363 ms against a 200 ms target.
