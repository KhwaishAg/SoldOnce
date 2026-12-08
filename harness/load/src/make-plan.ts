import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildPlan } from './plan';

/** Writes load/out/plan.json. Usage: ts-node load/src/make-plan.ts [checkouts] */
const checkouts = Number(process.argv[2] ?? 5000);
const plan = buildPlan({
  seed: 20261208,
  checkouts,
  duplicateShare: 0.05,
  reservations: 3000,
  abandonShare: 0.02,
});
const out = path.join(__dirname, '..', 'out');
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, 'plan.json'), JSON.stringify(plan));
console.log(
  JSON.stringify({
    checkouts: plan.checkouts.length,
    distinctKeys: new Set(plan.checkouts.map((c) => c.key)).size,
    reservations: plan.reservations.length,
    abandoned: plan.reservations.filter((r) => r.abandon).length,
    hotSkus: plan.hotSkus,
  }),
);
