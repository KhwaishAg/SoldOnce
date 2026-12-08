export interface AppConfig {
  port: number;
  replicaId: string;
  databaseUrl: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: Number(env.PORT ?? 3000),
    replicaId: env.REPLICA_ID ?? 'R1',
    databaseUrl: env.DATABASE_URL ?? '',
  };
}
