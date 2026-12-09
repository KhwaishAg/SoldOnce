import { loadConfig } from '../../src/common/config';

describe('loadConfig', () => {
  it('uses defaults when env is empty', () => {
    expect(loadConfig({})).toEqual({
      port: 3000,
      replicaId: 'R1',
      databaseUrl: '',
      reservationTtlSeconds: 300,
      sweepIntervalMs: 1000,
      sweeperEnabled: true,
      idempotencyWaitMs: 10000,
      idempotencyLockTimeoutMs: 10000,
      paymentUrl: 'http://mock-payment:4000',
      paymentTimeoutMs: 2000,
      sagaLeaseSeconds: 20,
      recoveryEnabled: true,
      recoveryIntervalMs: 1000,
      reconcileGraceSeconds: 15,
      reconcileBaseDelayMs: 1000,
      reconcileMaxDelayMs: 30000,
      reconcileMaxAttempts: 8,
      allocationBudgetMs: 50,
      allocationMaxCandidates: 64,
      hotSkuQueue: false,
      reportsDir: '../../harness/reports',
      testMode: false,
      crashAt: null,
    });
  });

  it('reads values from env', () => {
    const cfg = loadConfig({ PORT: '4000', REPLICA_ID: 'R2', DATABASE_URL: 'postgres://x' });
    expect(cfg).toMatchObject({ port: 4000, replicaId: 'R2', databaseUrl: 'postgres://x' });
  });

  it('reads reservation and sweeper settings', () => {
    const cfg = loadConfig({
      RESERVATION_TTL_SECONDS: '2',
      SWEEP_INTERVAL_MS: '200',
      SWEEPER_ENABLED: 'false',
    });
    expect(cfg).toMatchObject({
      reservationTtlSeconds: 2,
      sweepIntervalMs: 200,
      sweeperEnabled: false,
    });
  });

  it('reads idempotency timeouts', () => {
    const cfg = loadConfig({ IDEMPOTENCY_WAIT_MS: '1500', IDEMPOTENCY_LOCK_TIMEOUT_MS: '1000' });
    expect(cfg).toMatchObject({ idempotencyWaitMs: 1500, idempotencyLockTimeoutMs: 1000 });
  });

  it('reads payment and saga settings', () => {
    const cfg = loadConfig({
      PAYMENT_URL: 'http://p',
      PAYMENT_TIMEOUT_MS: '500',
      SAGA_LEASE_SECONDS: '5',
    });
    expect(cfg).toMatchObject({
      paymentUrl: 'http://p',
      paymentTimeoutMs: 500,
      sagaLeaseSeconds: 5,
    });
  });

  it('reads recovery settings and crash points', () => {
    const cfg = loadConfig({
      RECOVERY_ENABLED: 'false',
      TEST_MODE: 'true',
      CRASH_AT: 'AFTER_PAID',
    });
    expect(cfg).toMatchObject({ recoveryEnabled: false, testMode: true, crashAt: 'AFTER_PAID' });
  });
});
