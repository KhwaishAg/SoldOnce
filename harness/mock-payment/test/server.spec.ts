import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { Provider } from '../src/provider';
import { createMockPaymentServer } from '../src/server';

describe('mock payment HTTP API', () => {
  let server: Server;
  let base: string;
  const call = async (method: string, path: string, body?: object, timeoutMs = 2000) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: res.status, body: await res.json() };
  };
  const setMode = (mode: string, extra: object = {}) =>
    call('PUT', '/admin/mode', { mode, ...extra });

  beforeEach(async () => {
    server = createMockPaymentServer({ provider: new Provider(1), testMode: true, hangMs: 1500 });
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it('charges, queries, refuses to void a charge, and refunds', async () => {
    await setMode('success');
    expect(await call('POST', '/charges', { reference: 'p1', amountMinor: 900 })).toEqual({
      status: 200,
      body: { reference: 'p1', status: 'CHARGED' },
    });
    expect((await call('GET', '/charges/p1')).body).toMatchObject({
      status: 'CHARGED',
      amountMinor: 900,
    });
    expect((await call('POST', '/charges/p1/void')).body.status).toBe('CHARGED');
    expect((await call('POST', '/charges/p1/refund')).body.status).toBe('REFUNDED');
  });

  it('can answer slowly but still successfully', async () => {
    await setMode('success', { delayMs: 300 });
    const started = Date.now();
    expect((await call('POST', '/charges', { reference: 's', amountMinor: 1 })).body.status).toBe(
      'CHARGED',
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(280);
  });

  it('answers 404 NOT_FOUND for a reference it never saw', async () => {
    expect(await call('GET', '/charges/nope')).toEqual({
      status: 404,
      body: { reference: 'nope', status: 'NOT_FOUND' },
    });
  });

  it('a timeout does not answer in time, but the charge is visible to a query', async () => {
    await setMode('timeout_after_charge');
    await expect(
      call('POST', '/charges', { reference: 't1', amountMinor: 1 }, 300),
    ).rejects.toThrow();
    expect((await call('GET', '/charges/t1')).body.status).toBe('CHARGED');
  });

  it('late_charge lands after the client gave up, unless the reference was voided first', async () => {
    await setMode('late_charge', { lateChargeMs: 300 });
    await expect(
      call('POST', '/charges', { reference: 'late', amountMinor: 1 }, 100),
    ).rejects.toThrow();
    await expect(
      call('POST', '/charges', { reference: 'voided', amountMinor: 1 }, 100),
    ).rejects.toThrow();
    expect((await call('POST', '/charges/voided/void')).body.status).toBe('VOIDED');
    await new Promise((r) => setTimeout(r, 500));
    expect((await call('GET', '/charges/late')).body.status).toBe('CHARGED');
    expect((await call('GET', '/charges/voided')).body.status).toBe('VOIDED');
  });

  it('unavailable answers 503 to everything except admin', async () => {
    await setMode('unavailable');
    expect((await call('POST', '/charges', { reference: 'u', amountMinor: 1 })).status).toBe(503);
    expect((await call('GET', '/charges/u')).status).toBe(503);
    expect((await call('GET', '/admin/charges')).status).toBe(200);
  });

  it('lists every charge record for the invariant checker', async () => {
    await setMode('success');
    await call('POST', '/charges', { reference: 'a', amountMinor: 1 });
    await call('POST', '/charges', { reference: 'a', amountMinor: 1 });
    const { body } = await call('GET', '/admin/charges');
    expect(body.charges).toEqual([
      expect.objectContaining({ reference: 'a', status: 'CHARGED', chargeCalls: 2 }),
    ]);
  });

  it('rejects an unknown mode and a charge without a reference', async () => {
    expect((await setMode('chaos')).status).toBe(400);
    expect((await call('POST', '/charges', { amountMinor: 1 })).status).toBe(400);
  });

  it('hides admin endpoints outside test mode', async () => {
    const prod = createMockPaymentServer({ provider: new Provider(), testMode: false });
    await new Promise<void>((r) => prod.listen(0, r));
    const port = (prod.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/admin/charges`);
    expect(res.status).toBe(404);
    await new Promise((r) => prod.close(r));
  });
});
