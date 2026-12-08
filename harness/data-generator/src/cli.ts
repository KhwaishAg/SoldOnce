import { writeFileSync } from 'node:fs';
import { Client } from 'pg';
import { generateDataset } from './dataset';
import { FIXTURES, getFixture } from './fixtures';
import { loadData } from './load';

const DEFAULT_SEED = 20261208;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  if (process.argv.includes('--list')) {
    for (const f of Object.values(FIXTURES))
      console.log(`${f.name}: ${f.description}\n  expected: ${f.expected}`);
    return;
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');

  const fixtureName = arg('fixture');
  const seed = Number(arg('seed') ?? DEFAULT_SEED);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    if (fixtureName) {
      const fixture = getFixture(fixtureName);
      await loadData(client, fixture, `fixture:${fixture.name}`);
      console.log(
        JSON.stringify({ loaded: 'fixture', name: fixture.name, customer: fixture.customer }),
      );
    } else {
      const data = generateDataset(seed);
      await loadData(client, data, `seed:${seed}`);
      const customersOut = arg('customers-out');
      if (customersOut) writeFileSync(customersOut, JSON.stringify(data.customers));
      const sellable = data.inventory.reduce((s, r) => s + r.initialQty - r.safetyStock, 0);
      console.log(
        JSON.stringify({
          loaded: 'dataset',
          seed,
          nodes: data.nodes.length,
          skus: data.products.length,
          inventoryRows: data.inventory.length,
          sellableUnits: sellable,
          customers: data.customers.length,
        }),
      );
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
