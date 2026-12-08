import { execSync } from 'node:child_process';
import path from 'node:path';
import { Client } from 'pg';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';

export interface TestDb {
  container: StartedPostgreSqlContainer;
  url: string;
  client: Client;
  stop: () => Promise<void>;
}

/** Starts a real PostgreSQL 16 and applies every migration to the empty database. */
export async function startMigratedDb(): Promise<TestDb> {
  const container = await new PostgreSqlContainer('postgres:16').start();
  const url = container.getConnectionUri();
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '../..'),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
  const client = new Client({ connectionString: url });
  await client.connect();
  return {
    container,
    url,
    client,
    stop: async () => {
      await client.end();
      await container.stop();
    },
  };
}

/** True if the statement fails with a CHECK or other constraint violation. */
export async function rejects(
  client: Client,
  sql: string,
  params: unknown[] = [],
): Promise<string> {
  try {
    await client.query(sql, params);
  } catch (e) {
    return (e as { code?: string }).code ?? 'unknown';
  }
  throw new Error(`expected the statement to be rejected: ${sql}`);
}
