import { execSync } from 'node:child_process';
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
