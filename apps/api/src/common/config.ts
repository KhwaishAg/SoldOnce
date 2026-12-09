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
  /** FR-8: time budget for the allocation search, and how many nearest useful nodes it considers. */
  allocationBudgetMs: number;
  allocationMaxCandidates: number;
  /**
   * Level 3 hot-SKU handling: reservations queue per SKU (a PostgreSQL advisory lock per SKU)
   * instead of racing on the same stock rows. Off unless measured to help; see harness/bench.
   */
  hotSkuQueue: boolean;
  /** The saga worker: reconciles unknown payments and resumes sagas whose lease expired. */
  recoveryEnabled: boolean;
  recoveryIntervalMs: number;
  /** How long a reference may be NOT_FOUND at the provider before we void it. */
  reconcileGraceSeconds: number;
  /** Retry backoff for reconciliation: base * 2^attempt, capped. */
  reconcileBaseDelayMs: number;
  reconcileMaxDelayMs: number;
  /** Failed attempts to reach the provider before an unknown payment goes to NEEDS_REVIEW. */
  reconcileMaxAttempts: number;
  /** Where the harness writes its reports; the dashboard shows the latest ones. */
  reportsDir: string;
  /** Enables test-only features: crash points. */
  testMode: boolean;
  /** FR-11: the named saga step at which to SIGKILL this process (test mode only). */
  crashAt: string | null;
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
    sagaLeaseSeconds: Number(env.SAGA_LEASE_SECONDS ?? 20),
    recoveryEnabled: (env.RECOVERY_ENABLED ?? 'true') !== 'false',
    recoveryIntervalMs: Number(env.RECOVERY_INTERVAL_MS ?? 1000),
    reconcileGraceSeconds: Number(env.RECONCILE_GRACE_SECONDS ?? 15),
    reconcileBaseDelayMs: Number(env.RECONCILE_BASE_DELAY_MS ?? 1000),
    reconcileMaxDelayMs: Number(env.RECONCILE_MAX_DELAY_MS ?? 30000),
    reconcileMaxAttempts: Number(env.RECONCILE_MAX_ATTEMPTS ?? 8),
    allocationBudgetMs: Number(env.ALLOCATION_BUDGET_MS ?? 50),
    allocationMaxCandidates: Number(env.ALLOCATION_MAX_CANDIDATES ?? 64),
    hotSkuQueue: env.HOT_SKU_QUEUE === 'true',
    reportsDir: env.REPORTS_DIR ?? '../../harness/reports',
    testMode: env.TEST_MODE === 'true',
    crashAt: env.CRASH_AT || null,
  };
}
