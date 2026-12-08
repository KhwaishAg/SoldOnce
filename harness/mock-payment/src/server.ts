import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { MODES, Mode, Provider } from './provider';

export interface ServerOptions {
  provider: Provider;
  /** Mode switching, reset and the charge list exist only in test mode. */
  testMode: boolean;
  /** How long a "timeout" answer is held back. Far longer than any client timeout. */
  hangMs?: number;
}

function send(res: ServerResponse, status: number, body: unknown) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (chunks.length === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return typeof parsed === 'object' && parsed !== null ? parsed : {};
}

/**
 * HTTP API of the mock provider:
 *   POST /charges {reference, amountMinor}   GET /charges/:ref
 *   POST /charges/:ref/void                   POST /charges/:ref/refund
 * Test mode only: PUT /admin/mode {mode}, GET /admin/charges, POST /admin/reset.
 */
export function createMockPaymentServer(opts: ServerOptions): Server {
  const { provider } = opts;
  const hangMs = opts.hangMs ?? 60_000;
  const timers = new Set<NodeJS.Timeout>();
  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://mock');
      const parts = url.pathname.split('/').filter(Boolean);
      const method = req.method ?? 'GET';

      if (method === 'GET' && url.pathname === '/health')
        return send(res, 200, { status: 'ok', mode: provider.mode });

      if (parts[0] === 'admin') {
        if (!opts.testMode) return send(res, 404, { error: 'not found' });
        if (method === 'PUT' && parts[1] === 'mode') {
          const body = await readJson(req);
          if (!MODES.includes(body.mode as Mode))
            return send(res, 400, { error: `mode must be one of ${MODES.join(', ')}` });
          provider.mode = body.mode as Mode;
          if (typeof body.lateChargeMs === 'number') provider.lateChargeMs = body.lateChargeMs;
          provider.delayMs = typeof body.delayMs === 'number' ? body.delayMs : 0;
          return send(res, 200, {
            mode: provider.mode,
            lateChargeMs: provider.lateChargeMs,
            delayMs: provider.delayMs,
          });
        }
        if (method === 'GET' && parts[1] === 'charges')
          return send(res, 200, { charges: provider.all() });
        if (method === 'POST' && parts[1] === 'reset') {
          provider.reset();
          return send(res, 200, { reset: true });
        }
        return send(res, 404, { error: 'not found' });
      }

      if (parts[0] !== 'charges') return send(res, 404, { error: 'not found' });
      if (provider.mode === 'unavailable') return send(res, 503, { error: 'provider unavailable' });

      if (method === 'POST' && parts.length === 1) {
        const body = await readJson(req);
        const reference = body.reference;
        const amountMinor = body.amountMinor;
        if (
          typeof reference !== 'string' ||
          reference.length === 0 ||
          typeof amountMinor !== 'number'
        ) {
          return send(res, 400, { error: 'reference and amountMinor are required' });
        }
        const decision = provider.charge(reference, amountMinor);
        if (decision.kind === 'answer') {
          const answer = () => send(res, 200, { reference, status: decision.status });
          return provider.delayMs > 0 ? later(provider.delayMs, answer) : answer();
        }
        if (decision.kind === 'unavailable')
          return send(res, 503, { error: 'provider unavailable' });
        if (decision.chargeAfterMs !== null)
          later(decision.chargeAfterMs, () => provider.landLateCharge(reference, amountMinor));
        later(hangMs, () => send(res, 504, { error: 'gateway timeout' }));
        return;
      }

      const reference = decodeURIComponent(parts[1] ?? '');
      if (method === 'GET' && parts.length === 2) {
        const rec = provider.query(reference);
        return rec ? send(res, 200, rec) : send(res, 404, { reference, status: 'NOT_FOUND' });
      }
      if (method === 'POST' && parts[2] === 'void')
        return send(res, 200, { reference, status: provider.void(reference) });
      if (method === 'POST' && parts[2] === 'refund') {
        const status = provider.refund(reference);
        return status
          ? send(res, 200, { reference, status })
          : send(res, 404, { reference, status: 'NOT_FOUND' });
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      send(res, 400, { error: (err as Error).message });
    }
  });
  server.on('close', () => timers.forEach(clearTimeout));
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 4000);
  const provider = new Provider(Number(process.env.MOCK_SEED ?? 20261208));
  const testMode = process.env.TEST_MODE === 'true';
  if (process.env.PAYMENT_MODE) provider.mode = process.env.PAYMENT_MODE as Mode;
  createMockPaymentServer({ provider, testMode }).listen(port, () => {
    console.log(
      JSON.stringify({ msg: 'mock payment listening', port, testMode, mode: provider.mode }),
    );
  });
}
