# SoldOnce demo run

Ran at 2026-12-08T18:50:21.785Z. Result: **PASS**.
Every number below comes from this run; nothing is estimated.

## Load (through nginx, two replicas)

| | |
|---|---|
| Checkouts sent | 5000 (4767 distinct keys; the rest are same-key retries) |
| Duration | 55.8 s |
| Outcomes | 720 confirmed (201), 47 accepted with payment unknown (202), 122 declined (402), 4111 out of stock (409), 0 still in progress after retries (409), 0 undone after a payment problem (409), 0 other 409, 0 key reused (422), 0 other |
| Client retries with the same key | 47 (gave up: 0) |
| Checkout latency | p50 765 ms, p95 2786 ms, p99 3553.1 ms, max 23371 ms |
| Reservation latency (200/s) | p50 724.3 ms, p95 912.4 ms, p99 997.5 ms |
| Peak requests in flight | api1 101, api2 139 (each replica's own peak); 204 at once across both, sampled every second |

## Chaos

api1 was killed with SIGKILL 33.8 s into the load. Saga takeovers recorded: 32.
Reserved stock reached 0 **267.5 s** after the load stopped (limit 360 s).
Expired holds released by the sweeper: 109; maximum expiry lag 1 s.

## Replay

500 of 500 replayed keys returned identical responses. Orders before: 788, after: 788.

## Invariants (independent checker)

Settled: yes. PASS I1, PASS I2, PASS I3, PASS I4, PASS I5, PASS I6, PASS I7, PASS I8, PASS I9.
Totals: orders 788, confirmed 653, declined 110, failed 25, units_sold 1070, units_reserved 0, sellable_at_start 1200, provider_charged 653, provider_refunded 0, provider_voided 25.

## Why not every unit sold

1070 of 1200 sellable units sold; 130 did not.
After the load stopped, 123 units came back to stock with nobody left to buy them: 121 from expired carts, 2 from undone checkouts.

## Allocation, 200 small random orders through the real API

Split-shipment rate: per-line greedy 82.5%, set-cover greedy 53.5%, **ours 53.5%**, exhaustive 53.5%.
Proved optimal in 200 orders; matched exhaustive search in 200 of them.

## Allocation, 100 trap orders where greedy set cover goes wrong

Average shipments: per-line greedy 2.99, set-cover greedy 2.98, **ours 1.99**, exhaustive 1.99.
Ours used fewer shipments than set-cover greedy in 99 orders and than per-line greedy in 100; more than either in 0. Matched exhaustive search in 100.
