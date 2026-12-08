# SoldOnce demo run

Ran at 2026-12-08T18:29:44.000Z. Result: **PASS**.
Every number below comes from this run; nothing is estimated.

## Load (through nginx, two replicas)

| | |
|---|---|
| Checkouts sent | 5000 (4767 distinct keys; the rest are same-key retries) |
| Duration | 58.3 s |
| Outcomes | 720 confirmed (201), 50 accepted with payment unknown (202), 124 declined (402), 4106 conflicts such as out of stock (409), 0 other |
| Client retries with the same key | 62 (gave up: 0) |
| Checkout latency | p50 639 ms, p95 2376.1 ms, p99 3724.1 ms, max 26400 ms |
| Reservation latency (200/s) | p50 403.4 ms, p95 579.7 ms, p99 671.4 ms |
| Peak requests in flight | api1 104, api2 201 (each replica's own peak); 202 at once across both, sampled every second |

## Chaos

api1 was killed with SIGKILL 34 s into the load. Saga takeovers recorded: 43.
Reserved stock reached 0 **264.9 s** after the load stopped (limit 360 s).
Expired holds released by the sweeper: 113; maximum expiry lag 1 s.

## Replay

500 of 500 replayed keys returned identical responses. Orders before: 788, after: 788.

## Invariants (independent checker)

Settled: yes. PASS I1, PASS I2, PASS I3, PASS I4, PASS I5, PASS I6, PASS I7, PASS I8, PASS I9.
Totals: orders 788, confirmed 652, declined 110, failed 26, units_sold 1061, units_reserved 0, sellable_at_start 1200, provider_charged 652, provider_refunded 0, provider_voided 26.

## Allocation (200 orders through the real API)

Split-shipment rate: per-line greedy 82.5%, set-cover greedy 53.5%, **ours 53.5%**, exhaustive 53.5%.
Proved optimal in 200 orders; matched exhaustive search in 200 of them.
