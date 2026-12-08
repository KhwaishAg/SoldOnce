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
});
