# Public demo

Runs SoldOnce on two free plans: one Render web service for everything except the database, and a
Neon PostgreSQL. Local work and the test harness still use `docker-compose.yml`.

```mermaid
flowchart LR
  V[Visitor] --> R[Render, HTTPS]
  subgraph C[One container, 0.1 CPU and 512 MB]
    N[nginx: dashboard, rate limits] --> A1[API R1]
    N --> A2[API R2]
    A1 --> P[Mock payment provider]
    A2 --> P
    S[start.mjs: starts and restarts every part, places demo orders]
  end
  R --> N
  A1 --> DB[(Neon PostgreSQL)]
  A2 --> DB
```

## Deploy

1. **Neon**: create a project named `soldonce`, PostgreSQL 16, region AWS Singapore. Under *Connect*, turn
   **connection pooling off** and copy the connection string. (Each replica keeps its own pool.)
2. **Render**: *New* > *Blueprint*, choose this repository and the branch `deploy/live-demo`. Paste the
   Neon string when it asks for `DATABASE_URL`, then apply. `render.yaml` holds everything else.
3. The address is `https://<service name>.onrender.com`. Check `/ready`, then open `/`.

## How it behaves

- **It sleeps.** Render stops a free service after 15 minutes without visitors, and the next visit
  waits about a minute. Open it before you show it to someone.
- **Every start is a clean start.** `start.mjs` empties the database, loads the seeded flash-sale
  data, places 60 orders, then one every 20 seconds. The mock provider keeps charges in memory, so
  keeping old orders would leave them without a matching charge.
  **Never point `DATABASE_URL` at a database with anything you want to keep.**
- **Do not add an uptime pinger.** While awake, the workers query the database every second, so
  Neon never pauses. Its free plan has 100 compute-hours a month: about 400 hours awake at the
  smallest size, less than a whole month.
- **Two replicas, one machine.** Both run as separate processes in one container, so this shows the
  coordination between replicas, not tolerance of a machine failure. A replica that dies is
  restarted after a second.
- **Anyone can use it.** The API has no login. nginx limits each visitor to 20 requests/s and
  2 writes/s, hides the provider's charge list and reset, and a changed provider mode goes back
  to `random` after 5 minutes.

## Try the image locally

```bash
docker build -f deploy/Dockerfile -t soldonce-demo .
docker run --rm -p 10000:10000 --cpus 0.1 --memory 512m \
  -e DEMO_RESET_ON_START=true -e DATABASE_URL=postgres://... soldonce-demo
```
