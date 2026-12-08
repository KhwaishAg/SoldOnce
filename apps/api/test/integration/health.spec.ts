import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';

describe('health and ready (real PostgreSQL)', () => {
  let pg: StartedPostgreSqlContainer;
  let app: INestApplication;

  beforeAll(async () => {
    pg = await new PostgreSqlContainer('postgres:16').start();
    process.env.DATABASE_URL = pg.getConnectionUri();
    process.env.REPLICA_ID = 'R9';
    const { AppModule } = await import('../../src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  it('GET /health reports the replica id', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok', replica: 'R9' });
  });

  it('GET /ready is 200 while the database is up', async () => {
    const res = await request(app.getHttpServer()).get('/ready').expect(200);
    expect(res.body.database).toBe('up');
  });

  it('GET /ready is 503 when the database is down', async () => {
    await pg.stop();
    await request(app.getHttpServer()).get('/ready').expect(503);
  });
});
