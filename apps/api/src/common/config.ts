export interface AppConfig {
  port: number;
  replicaId: string;
  databaseUrl: string;
  /** How long a reservation holds stock before it expires. */
  reservationTtlSeconds: number;
  /** How often the expiry sweeper looks for expired holds. */
  sweepIntervalMs: number;
  /** Tests switch the background sweeper off and call it by hand. */
  sweeperEnabled: boolean;
  /** How long a duplicate request waits for the first one before answering 409 REQUEST_IN_PROGRESS. */
  idempotencyWaitMs: number;
  /** How long a duplicate may wait on an uncommitted key in the database (lock_timeout). */
  idempotencyLockTimeoutMs: number;
  /** Base URL of the payment provider. */
  paymentUrl: string;
  /** Timeout for one provider call. Must be shorter than the saga lease. */
  paymentTimeoutMs: number;
  /** How long a replica owns a saga it is driving before another may take it over. */
  sagaLeaseSeconds: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: Number(env.PORT ?? 3000),
    replicaId: env.REPLICA_ID ?? 'R1',
    databaseUrl: env.DATABASE_URL ?? '',
    reservationTtlSeconds: Number(env.RESERVATION_TTL_SECONDS ?? 300),
    sweepIntervalMs: Number(env.SWEEP_INTERVAL_MS ?? 1000),
    sweeperEnabled: (env.SWEEPER_ENABLED ?? 'true') !== 'false',
    idempotencyWaitMs: Number(env.IDEMPOTENCY_WAIT_MS ?? 10000),
    idempotencyLockTimeoutMs: Number(env.IDEMPOTENCY_LOCK_TIMEOUT_MS ?? 10000),
    paymentUrl: env.PAYMENT_URL ?? 'http://mock-payment:4000',
    paymentTimeoutMs: Number(env.PAYMENT_TIMEOUT_MS ?? 2000),
    sagaLeaseSeconds: Number(env.SAGA_LEASE_SECONDS ?? 30),
  };
}
