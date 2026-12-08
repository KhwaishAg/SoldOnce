# SoldOnce

Distributed inventory reservation, checkout and fulfilment allocation engine.

## Run

```bash
cp .env.example .env
docker compose up --build
curl localhost:8080/health   # repeat: replies alternate between R1 and R2
curl localhost:8080/ready
```

## Seed data

Migrations run automatically when the stack starts. To load the flash-sale dataset
(205 nodes, 50 SKUs, 1,200 sellable units) from your machine:

```bash
cd harness && npm ci
DATABASE_URL=postgres://soldonce:<password>@localhost:5433/soldonce npm run seed
npm run seed -- --list                      # worked-example fixtures
DATABASE_URL=... npm run seed -- --fixture fewest-shipments
```

## Test

```bash
cd apps/api
npm ci
npm run lint
npm test   # needs Docker for Testcontainers
```

Work in progress. Known limits and next steps will be added at the end.
