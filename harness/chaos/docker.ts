import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** The repository root, where docker-compose.yml lives. */
export const ROOT = path.resolve(__dirname, '..', '..');

export function compose(args: string, opts: { quiet?: boolean } = {}): string {
  return execSync(`docker compose ${args}`, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: opts.quiet ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'inherit'],
  });
}

/** The chaos controller: SIGKILL a replica, exactly like `kill -9`. No graceful shutdown runs. */
export function killReplica(service: 'api1' | 'api2'): void {
  compose(`kill -s SIGKILL ${service}`, { quiet: true });
}

export function startReplica(service: 'api1' | 'api2'): void {
  compose(`start ${service}`, { quiet: true });
}

/** The same defaults as docker-compose.yml, overridden by .env when there is one. */
export function databaseUrl(): string {
  const file = path.join(ROOT, '.env');
  const vars: Record<string, string> = existsSync(file)
    ? Object.fromEntries(
        readFileSync(file, 'utf8')
          .split(/\r?\n/)
          .filter((l) => l.includes('=') && !l.startsWith('#'))
          .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
      )
    : {};
  const user = vars.POSTGRES_USER ?? 'soldonce';
  const password = vars.POSTGRES_PASSWORD ?? 'soldonce-local';
  const db = vars.POSTGRES_DB ?? 'soldonce';
  return `postgres://${user}:${password}@localhost:${vars.POSTGRES_HOST_PORT ?? 5433}/${db}`;
}
