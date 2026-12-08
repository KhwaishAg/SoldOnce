# SoldOnce

Distributed inventory reservation, checkout and fulfilment allocation engine.

## Run

```bash
cp .env.example .env
docker compose up --build
curl localhost:8080/health   # repeat: replies alternate between R1 and R2
curl localhost:8080/ready
```

## Test

```bash
cd apps/api
npm ci
npm run lint
npm test   # needs Docker for Testcontainers
```

Work in progress. Known limits and next steps will be added at the end.
