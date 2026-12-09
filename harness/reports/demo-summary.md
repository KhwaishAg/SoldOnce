# SoldOnce demo run

Ran at 2026-12-09T03:59:23.815Z. Result: **PASS**.
Every number below comes from this run; nothing is estimated.

## Load (through nginx, two replicas)

| | |
|---|---|
| Checkouts sent | 5000 (4767 distinct keys; the rest are same-key retries) |
| Duration | 58.9 s |
| Outcomes | 699 confirmed (201), 50 accepted with payment unknown (202), 127 declined (402), 4124 out of stock (409), 0 still in progress after retries (409), 0 undone after a payment problem (409), 0 other 409, 0 key reused (422), 0 other |
| Client retries with the same key | 33 (gave up: 0) |
| Checkout latency | p50 720 ms, p95 2232 ms, p99 2898.2 ms, max 25654 ms |
| Reservation latency (200/s) | p50 279.6 ms, p95 362.9 ms, p99 410.9 ms |
| Peak requests in flight | api1 112, api2 114 (each replica's own peak); 204 at once across both, sampled every second |

## Chaos

api1 was killed with SIGKILL 33.6 s into the load. Saga takeovers recorded: 27.
Reserved stock reached 0 **264.1 s** after the load stopped (limit 360 s).
Expired holds released by the sweeper: 122; maximum expiry lag 1 s.

## Replay

500 of 500 replayed keys returned identical responses. Orders before: 780, after: 780.

## Invariants (independent checker)

Settled: yes. PASS I1, PASS I2, PASS I3, PASS I4, PASS I5, PASS I6, PASS I7, PASS I8, PASS I9.
Totals: orders 780, confirmed 645, declined 109, failed 26, units_sold 1056, units_reserved 0, sellable_at_start 1200, provider_charged 645, provider_refunded 0, provider_voided 26.

## Why not every unit sold

1056 of 1200 sellable units sold; 144 did not.
After the load stopped, 136 units came back to stock with nobody left to buy them: 135 from expired carts, 1 from undone checkouts.

## Allocation, 200 small random orders through the real API

Split-shipment rate: per-line greedy 82.5%, set-cover greedy 53.5%, **ours 53.5%**, exhaustive 53.5%.
**Level 2 check:** split-shipment rate 53.5% against the brief's greedy baseline (nearest node per line) 82.5%: strictly below, yes.
Proved optimal in 200 orders; matched exhaustive search in 200 of them.

## Allocation, 100 trap orders where greedy set cover goes wrong

Split-shipment rate: per-line greedy 100.0%, set-cover greedy 99.0%, **ours 99.0%**, exhaustive 99.0%.
Average shipments: per-line greedy 2.99, set-cover greedy 2.98, **ours 1.99**, exhaustive 1.99.
Ours used fewer shipments than set-cover greedy in 99 orders and than per-line greedy in 100; more than either in 0. Matched exhaustive search in 100.
