// k6 load test. Runs in the grafana/k6 container (Compose profile "load").
// Scenario "reservations" (first, alone, 0-15 s): 200 reservations per second, each released
// again unless abandoned. Measured on its own, as NFR-5 describes.
// Scenario "checkouts" (from 17 s): every planned cart checkout through nginx, as fast as the
// VUs allow. The replica is killed during this storm.
// A client retries with the SAME key on 5xx, connection errors and 409 REQUEST_IN_PROGRESS,
// exactly as the design expects real clients to do when a replica dies under them.
import http from 'k6/http';
import exec from 'k6/execution';
import { sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://nginx';
const planFile = __ENV.PLAN || '/plan/plan.json';
const checkouts = new SharedArray('checkouts', () => JSON.parse(open(planFile)).checkouts);
const reservations = new SharedArray('reservations', () => JSON.parse(open(planFile)).reservations);

const checkoutMs = new Trend('checkout_ms', true);
const reserveMs = new Trend('reserve_ms', true);
const outcome = {
  201: new Counter('checkout_201_confirmed'),
  202: new Counter('checkout_202_accepted'),
  402: new Counter('checkout_402_declined'),
  422: new Counter('checkout_422_key_reused'),
};
// A 409 means different things; count each error code on its own.
const conflicts = {
  OUT_OF_STOCK: new Counter('checkout_409_out_of_stock'),
  REQUEST_IN_PROGRESS: new Counter('checkout_409_in_progress'),
  CHECKOUT_FAILED: new Counter('checkout_409_checkout_failed'),
};
const otherConflict = new Counter('checkout_409_other');
const otherStatus = new Counter('checkout_other_status');
const retries = new Counter('client_retries');
const gaveUp = new Counter('client_gave_up');

export const options = {
  scenarios: {
    checkouts: {
      executor: 'shared-iterations',
      exec: 'checkout',
      vus: Number(__ENV.VUS || 200),
      iterations: checkouts.length,
      startTime: __ENV.CHECKOUT_START || '17s',
      maxDuration: '15m',
    },
    reservations: {
      executor: 'constant-arrival-rate',
      exec: 'reserve',
      rate: Number(__ENV.RESERVE_RATE || 200),
      timeUnit: '1s',
      duration: __ENV.RESERVE_DURATION || '15s',
      preAllocatedVUs: 100,
      maxVUs: 400,
    },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
};

function post(path, key, body, tag) {
  const params = {
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, 'X-Client-Id': 'load' },
    tags: { name: tag },
    timeout: '60s',
  };
  let res;
  for (let attempt = 0; attempt < 8; attempt++) {
    res = http.post(`${BASE}${path}`, body === null ? null : JSON.stringify(body), params);
    const inProgress =
      res.status === 409 && res.body && res.body.indexOf('REQUEST_IN_PROGRESS') >= 0;
    if (res.status !== 0 && res.status < 500 && !inProgress) return res;
    retries.add(1);
    sleep(Math.min(0.25 * 2 ** attempt, 4));
  }
  gaveUp.add(1);
  return res;
}

export function checkout() {
  const item = checkouts[exec.scenario.iterationInTest];
  const started = Date.now();
  const res = post('/api/v1/checkout', item.key, item.body, 'checkout');
  checkoutMs.add(Date.now() - started);
  if (res.status === 409) {
    let code = '';
    try {
      code = res.json('error.code');
    } catch (e) {
      code = '';
    }
    (conflicts[code] || otherConflict).add(1);
  } else {
    (outcome[res.status] || otherStatus).add(1);
  }
}

export function reserve() {
  const item = reservations[exec.scenario.iterationInTest % reservations.length];
  const res = post('/api/v1/reservations', item.key, item.body, 'reserve');
  reserveMs.add(res.timings.duration);
  if (res.status === 201 && !item.abandon) {
    const id = res.json('reservationId');
    post(`/api/v1/reservations/${id}/release`, `${item.key}-release`, null, 'release');
  }
}

export function handleSummary(data) {
  return { '/reports/k6-summary.json': JSON.stringify(data, null, 2) };
}
