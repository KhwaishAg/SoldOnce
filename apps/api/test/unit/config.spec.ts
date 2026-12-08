import { loadConfig } from '../../src/common/config';

describe('loadConfig', () => {
  it('uses defaults when env is empty', () => {
    expect(loadConfig({})).toEqual({ port: 3000, replicaId: 'R1', databaseUrl: '' });
  });

  it('reads values from env', () => {
    const cfg = loadConfig({ PORT: '4000', REPLICA_ID: 'R2', DATABASE_URL: 'postgres://x' });
    expect(cfg).toEqual({ port: 4000, replicaId: 'R2', databaseUrl: 'postgres://x' });
  });
});
