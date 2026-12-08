import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkInvariants, summarise } from './check';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

/**
 * Usage: DATABASE_URL=... PAYMENT_URL=... ts-node invariants/src/cli.ts [--wait seconds] [--out dir]
 * Prints a summary, writes invariants.json and invariants.txt to --out, exits 1 on any failure.
 */
async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const providerUrl = process.env.PAYMENT_URL ?? 'http://localhost:4000';
  const report = await checkInvariants({
    databaseUrl,
    providerUrl,
    maxWaitMs: Number(arg('wait') ?? 60) * 1000,
  });
  const text = summarise(report);
  console.log(text);
  const out = arg('out');
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, 'invariants.json'), JSON.stringify(report, null, 2));
    writeFileSync(path.join(out, 'invariants.txt'), `${text}\n`);
  }
  process.exit(report.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(2);
});
