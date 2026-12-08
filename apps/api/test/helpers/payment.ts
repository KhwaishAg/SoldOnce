import { ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';

const HARNESS = path.resolve(__dirname, '../../../../harness');

export interface MockCharge {
  reference: string;
  status: string;
  amountMinor: number;
  chargeCalls: number;
}

export interface MockPayment {
  url: string;
  setMode: (mode: string, extra?: { delayMs?: number; lateChargeMs?: number }) => Promise<void>;
  charges: () => Promise<MockCharge[]>;
  reset: () => Promise<void>;
  stop: () => Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

/** Starts the harness mock payment service as its own process. The API only sees its URL. */
export async function startMockPayment(): Promise<MockPayment> {
  const port = await freePort();
  const child: ChildProcess = spawn(
    process.execPath,
    [
      path.join(HARNESS, 'node_modules/ts-node/dist/bin.js'),
      '--transpile-only',
      'mock-payment/src/server.ts',
    ],
    {
      cwd: HARNESS,
      env: { ...process.env, PORT: String(port), TEST_MODE: 'true' },
      stdio: 'ignore',
    },
  );
  const url = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 150 && !up; i++) {
    try {
      up = (await fetch(`${url}/health`)).ok;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!up) {
    child.kill();
    throw new Error('the mock payment service did not start');
  }
  const admin = async (method: string, p: string, body?: object) => {
    const res = await fetch(`${url}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`mock admin ${p}: ${res.status}`);
    return res.json();
  };
  return {
    url,
    setMode: async (mode, extra = {}) => {
      await admin('PUT', '/admin/mode', { mode, ...extra });
    },
    charges: async () => (await admin('GET', '/admin/charges')).charges,
    reset: async () => {
      await admin('POST', '/admin/reset');
    },
    stop: async () => {
      child.kill();
      await new Promise((r) => setTimeout(r, 100));
    },
  };
}
