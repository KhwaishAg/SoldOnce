# SoldOnce: Design

Khwaish Agarwala. Problem P1, omnichannel inventory reservation and allocation.

## 1. The hard core

These are the four problems that decide whether the system is correct. Everything else is plumbing.

1. **No oversell across two replicas, without one global lock.** Two shoppers on two replicas can try to take the last unit in the same millisecond. I never read stock and then write it. Every stock change is one conditional `UPDATE ... WHERE on_hand - reserved - safety_stock >= q`. PostgreSQL locks only that one (sku, node) row, so the second request sees zero rows changed and gets `409 OUT_OF_STOCK`. Different SKUs and different nodes never wait for each other.
2. **A payment timeout is neither success nor failure.** I store it as its own state, `PAYMENT_UNKNOWN`. The stock stays held. A reconciler asks the provider "what happened to reference X?" and only then continues or undoes. I never guess.
3. **Allocation is a set-cover problem.** Picking the nearest node for each line splits orders. I search plans of 1 node, then 2, and so on, with branch and bound on distance, inside a 50 ms budget. If the budget runs out I return the best valid plan found and mark it `optimal: false`.
4. **Recovery after `kill -9`.** All saga state lives in PostgreSQL, never in memory. Each saga has a lease. Any replica's recovery worker claims sagas whose lease has expired and resumes them from the stored state.

## 2. Components

```mermaid
flowchart TD
  C[Clients / load harness / dashboard] --> N[nginx round robin]
  N --> A[API replica R1]
  N --> B[API replica R2]
  subgraph Replica [each replica: same code]
    M[reservation, checkout, idempotency, inventory, allocation, payment client]
    W[workers: expiry sweeper, reconciler, saga recovery]
  end
  A --> DB[(PostgreSQL 16)]
  B --> DB
  A --> P[Mock payment service]
  B --> P
  H[harness: invariant checker] -. reads .-> DB
  H -. reads charges .-> P
  X[harness: chaos] -. docker kill .-> A
```

Replicas are stateless. PostgreSQL is the only source of truth. The payment mock runs in its own container, so killing a replica does not erase what was charged. The `harness/` folder never imports application code.

## 3. Data model (main tables)

- `inventory (sku, node_id)`: `initial_qty, on_hand, reserved, sold, safety_stock`, with CHECK constraints for I1 to I3.
- `reservations` and `reservation_lines`: holds at specific nodes, with `expires_at`. The reservation also stores the customer's `lat, lng`, because allocation at checkout needs it.
- `orders`, `order_lines`, `payments (reference UNIQUE)`, `allocations`, `allocation_runs`.
- `sagas`: `state, version, lease_owner, lease_until, next_run_at, attempts`, plus `saga_steps` as history.
- `idempotency_records (client_id, route, key)`: request hash, status, stored response.
- `stock_ledger`: append-only. Each type has a fixed effect, so replaying the ledger rebuilds stock (I5):

| Type | on_hand | reserved | sold |
|---|---|---|---|
| SEED, ADJUST | +q | | |
| HOLD | | +q | |
| RELEASE | | -q | |
| MOVE | | -q at old node, +q at new node (two rows) | |
| SALE | -q | -q | +q |

## 4. Invariants I prove

Per (sku, node): I1 `sold + reserved + free = initial_qty`; I2 nothing negative, `on_hand >= reserved`; I3 `free >= safety_stock`; I4 `reserved` equals the sum of open hold lines; I5 the ledger replays to current stock.
Across orders: I6 a confirmed order has exactly one successful charge; I7 allocated quantity equals ordered quantity; I8 once settled, every unrefunded charge has a confirmed order (checked against the mock provider's own records); I9 one key gives at most one business effect.
I1 to I3 are CHECK constraints, so the database itself rejects a bad write. The rest are checked by an independent checker in `harness/invariants` that reads PostgreSQL and the provider directly.

## 5. Consistency model

- **Strong consistency inside PostgreSQL, at READ COMMITTED.** Correctness comes from conditional updates and row locks, not from a stricter isolation level. A stricter level would add retries without making anything safer.
- **Fixed lock order.** A multi-SKU cart updates rows in (sku, node_id) order, so two overlapping carts cannot deadlock.
- **All or nothing per cart.** If any line fails, I roll back to a savepoint and re-plan, up to 3 times. A cart is fully held or not held at all.
- **Database time only.** Expiry and leases use `now()` in PostgreSQL, so clock drift between replicas does not matter.
- **Sagas instead of distributed transactions.** The provider call is a network call, so no transaction stays open across it. Each saga step is a short transaction that checks `version`. A replica that lost its lease changes nothing.
- **Eventual consistency only in two places:** expiry (at most about 5 s late) and reconciliation of unknown payments.

## 6. Checkout saga

1. One transaction: the idempotency record (`IN_PROGRESS`), `HELD -> LOCKED`, the order, and the saga in `PAYMENT_PENDING` with a new payment reference and a lease. `STARTED` exists only inside this transaction, so there is no crash point between "saga created" and "reference known".
2. Call the provider, with no transaction open and a timeout shorter than the lease.
3. Record `PAID`, `PAYMENT_DECLINED` or `PAYMENT_UNKNOWN`.
4. Allocate, then move the holds to the new plan in one transaction. If a move fails, keep the original holds, which are already a valid plan.
5. Confirm: reserved and on_hand go down, sold goes up, ledger rows are written, and the final response is stored under the key.

States: `PAYMENT_PENDING -> PAID | PAYMENT_DECLINED | PAYMENT_UNKNOWN`. `PAYMENT_UNKNOWN -> PAID | COMPENSATING | NEEDS_REVIEW`. `NEEDS_REVIEW -> PAID | COMPENSATING` (the reconciler keeps retrying). `PAID -> ALLOCATED -> CONFIRMED`. `PAID | ALLOCATED -> COMPENSATING -> FAILED`. Terminal states: `CONFIRMED`, `PAYMENT_DECLINED` (its stock is released in the same transaction) and `FAILED`.

Compensation is the reverse of what was done: void an uncharged reference, or refund a charge, then release the stock. Each step is idempotent, so a crash during compensation is simply resumed.

## 7. Idempotency

Every POST needs `Idempotency-Key`, scoped by `X-Client-Id` and route. The key is written in the same transaction as the effect, so a crash leaves both or neither. The same key with a different body returns `422`. A replay returns the stored status and body. A duplicate of a short write waits on the unique key, bounded by `lock_timeout`. A duplicate checkout polls the record for up to 10 s without holding a connection. Once the order exists, it gets `202` with the order ID, and otherwise `409 REQUEST_IN_PROGRESS`. Clients retry with the same key, including after a `502` from nginx when a replica dies mid-request.

## 8. Allocation and its cost

- Objective: fewest nodes first, then the smallest total haversine distance.
- Search: try plans of size 1, then 2, and so on. Branch and bound prunes a partial plan when its distance already exceeds the best plan, or when the remaining slots cannot cover the remaining quantity. A line may split across nodes, so I never drop a node only because a nearer one stocks more.
- Cost: with 205 nodes, size 2 is about 21,000 pairs and size 3 about 1.4 million. Most orders finish at size 1 or 2 well inside 50 ms. Bigger ones hit the budget and return the best plan found with `optimal: false`.
- Baselines: per-line greedy (nearest node per line) and set-cover greedy (the node covering the most remaining units first). On small cases all three are checked against exhaustive search. The harness prints split rates, and mine must be strictly below per-line greedy.
- The engine is a pure function with no I/O, so it is easy to test. Its explanation (`GET /orders/{id}/allocation`) is built from the real comparisons the search made.
- Allocation runs after payment, as the brief requires. The reservation already holds a valid plan, so if moving holds fails, I keep that plan and the order is still correct.

## 9. How I test the hard core

- Concurrency tests on real PostgreSQL (Testcontainers) with two app instances: last-unit race, 100 requests for 10 units, overlapping multi-SKU carts, two sweepers, expiry against checkout, 100 duplicates of one key. Each runs 20 times.
- Crash points (`CRASH_AT`, test mode only) SIGKILL the process at each saga step. The test then checks that recovery settles the saga with I1 to I9 holding.
- Harness: 5,000 checkouts through nginx with duplicate keys, a real `docker kill` of one replica mid-run, 500 replayed keys, and the invariant checker at the end. Reports with p50, p95 and p99 are saved from the real run.

## 10. Failure modes

| Failure | What happens |
|---|---|
| Last-unit race | Conditional update: one wins, the other gets 409 |
| Replica dies before commit | PostgreSQL rolls back; nothing changed |
| Replica dies mid-saga | Lease expires; the other replica claims it with `SKIP LOCKED` within 30 s and resumes |
| Dies during the payment call | Recovery queries the provider by reference before anything else |
| Payment timeout | `PAYMENT_UNKNOWN`; stock held; reconcile by query with backoff |
| Late charge after a timeout | Void the reference before releasing; a voided reference can never be charged |
| Provider down for long | `NEEDS_REVIEW`, stock stays held, alert logged. This is a known limit: that stock is locked until the provider answers |
| Both sweepers see one hold | `SKIP LOCKED` plus a status check: exactly one release |
| Expiry vs checkout | Both are conditional on `status = HELD` (checkout also on `expires_at > now()`): one wins |
| Database down | Fail closed; `/ready` returns 503; workers resume when it returns |
| Allocation over budget | Best plan found, else set-cover greedy, else existing holds; `optimal: false` |

## 11. What I left out, and why

- **Authentication and accounts.** `X-Client-Id` is trusted, so all anonymous clients share one key space.
- **Redis, Kafka and queues.** PostgreSQL row locks and `SKIP LOCKED` workers are enough at this scale and remove a whole class of dual-write bugs.
- **Hot-SKU sharded counters.** I only add these if measurements show contention on a single row is the bottleneck.
- **Partial fulfilment, returns and cancellation after confirmation.** An order ships completely or not at all.
- **Stricter isolation (SERIALIZABLE).** It would add retry storms under a flash sale and buys nothing that the conditional updates don't already give.
- **Re-running the optimiser at reservation time.** Holds are placed by a simple feasible picker, and the optimiser runs once at checkout. This keeps reservations fast.
- **Risks that remain:** a long provider outage keeps stock held (`NEEDS_REVIEW`). The allocation search can return a non-optimal plan under the time budget, and it says so.
